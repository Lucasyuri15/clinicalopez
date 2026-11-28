-- Cobrança (Fase 5A): o gatilho de INSERT de appointment_payments passa a tomar a trava por atendimento
-- (pg_advisory_xact_lock, a mesma do gatilho de troca de forma de atendimento da 0051 e do desfazer da
-- 0050) LOGO DEPOIS da checagem de papel e dos carimbos, ANTES de ler o status e o valor/convênio do
-- atendimento. Na 0049 a trava vinha depois dessas leituras: um pagamento P lia o valor antigo, uma troca
-- de forma S tomava a trava, passava em "nenhum pagamento valendo", mudava o valor e confirmava; P então
-- tomava a trava, não achava pagamento valendo e gravava o pagamento com o valor (amount_cents) já
-- velho. A explicação da 0051 ("a mesma trava serializa com um pagamento novo") só é verdadeira com a
-- trava antes das leituras, que é o que esta migração faz; a 0051 não é editada (migração aplicada).
-- Nada mais muda: o corpo é o da 0049, com a trava movida.
CREATE OR REPLACE FUNCTION app.appointment_payments_guard_insert()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
	v_uid uuid := (SELECT auth.uid());
	v_role public.user_role;
	v_today date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
	v_status text;
	v_patient uuid;
	v_insurance uuid;
	v_price integer;
	v_origin public.appointment_payments%ROWTYPE;
	v_origin_status text;
	v_origin_patient uuid;
BEGIN
	IF v_uid IS NULL THEN
		RETURN NEW;
	END IF;
	v_role := app.current_app_role();
	IF v_role IS NULL OR v_role NOT IN ('admin', 'reception') THEN
		RAISE EXCEPTION 'payment: not allowed' USING ERRCODE = '42501';
	END IF;

	NEW.created_by := v_uid;
	NEW.created_at := now();
	IF NEW.undone_at IS NOT NULL OR NEW.undone_by IS NOT NULL
		OR NEW.refunded_on IS NOT NULL OR NEW.refunded_at IS NOT NULL OR NEW.refunded_by IS NOT NULL THEN
		RAISE EXCEPTION 'payment: a new payment cannot be born closed' USING ERRCODE = '23514';
	END IF;

	-- A trava vem ANTES de qualquer leitura de appointments e appointment_prices.
	PERFORM pg_advisory_xact_lock(hashtextextended('appointment-payment:' || NEW.appointment_id::text, 0));

	SELECT ap.status, ap.patient_id INTO v_status, v_patient
	FROM public.appointments AS ap
	WHERE ap.id = NEW.appointment_id;
	IF NOT FOUND THEN
		RAISE EXCEPTION 'payment: not allowed' USING ERRCODE = '42501';
	END IF;
	SELECT pr.insurance_id, pr.price_cents INTO v_insurance, v_price
	FROM public.appointment_prices AS pr
	WHERE pr.appointment_id = NEW.appointment_id;
	IF NOT FOUND OR v_insurance IS NOT NULL OR v_price IS NULL OR v_price <= 0 THEN
		RAISE EXCEPTION 'payment: only private appointments with a price can be charged' USING ERRCODE = '23514';
	END IF;
	NEW.amount_cents := v_price;

	IF EXISTS (
		SELECT 1 FROM public.appointment_payments AS p
		WHERE p.appointment_id = NEW.appointment_id
			AND p.undone_at IS NULL
			AND p.refunded_at IS NULL
			AND NOT EXISTS (
				SELECT 1 FROM public.appointment_payments AS d
				WHERE d.transferred_from = p.id AND d.undone_at IS NULL
			)
	) THEN
		RAISE EXCEPTION 'payment: the appointment already has a live payment' USING ERRCODE = '23505';
	END IF;

	IF v_status NOT IN ('scheduled', 'confirmed', 'done') THEN
		RAISE EXCEPTION 'payment: the appointment cannot be charged in this status' USING ERRCODE = '23514';
	END IF;

	IF NEW.transferred_from IS NULL THEN
		IF NEW.paid_on > v_today THEN
			RAISE EXCEPTION 'payment: the payment date cannot be in the future' USING ERRCODE = '23514';
		END IF;
	ELSE
		SELECT * INTO v_origin
		FROM public.appointment_payments AS o
		WHERE o.id = NEW.transferred_from
		FOR UPDATE;
		IF NOT FOUND OR v_origin.undone_at IS NOT NULL OR v_origin.refunded_at IS NOT NULL THEN
			RAISE EXCEPTION 'payment: the origin of the transfer is not available' USING ERRCODE = '23514';
		END IF;
		IF EXISTS (
			SELECT 1 FROM public.appointment_payments AS d
			WHERE d.transferred_from = v_origin.id AND d.undone_at IS NULL
		) THEN
			RAISE EXCEPTION 'payment: the origin of the transfer already has a destination' USING ERRCODE = '23514';
		END IF;
		SELECT ap.status, ap.patient_id INTO v_origin_status, v_origin_patient
		FROM public.appointments AS ap
		WHERE ap.id = v_origin.appointment_id;
		IF NOT FOUND
			OR v_origin_status NOT IN ('cancelled', 'no_show')
			OR v_origin_patient IS DISTINCT FROM v_patient
			OR v_origin.amount_cents <> v_price THEN
			RAISE EXCEPTION 'payment: the transfer is not allowed for these appointments' USING ERRCODE = '23514';
		END IF;
		NEW.method := v_origin.method;
		NEW.paid_on := v_origin.paid_on;
	END IF;
	RETURN NEW;
END
$$;
