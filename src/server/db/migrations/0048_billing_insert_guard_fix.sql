-- Cobrança (Fase 5A): correção do gatilho de INSERT de appointment_payments (0047). A 0047 lia a linha de
-- appointment_prices com FOR SHARE, mas a trava de linha exige o privilégio UPDATE na tabela e
-- appointment_prices não o concede a ninguém (o valor copiado é imutável: só SELECT e INSERT, 0025), então
-- todo INSERT de admin ou recepção falhava com 42501. Sem a trava: o valor copiado não muda, não há o que
-- proteger. O atendimento continua lido com FOR SHARE (o status dele pode mudar). O resto da função é o
-- da 0047, sem alteração.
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

	SELECT ap.status, ap.patient_id INTO v_status, v_patient
	FROM public.appointments AS ap
	WHERE ap.id = NEW.appointment_id
	FOR SHARE;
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

	PERFORM pg_advisory_xact_lock(hashtextextended('appointment-payment:' || NEW.appointment_id::text, 0));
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
		WHERE ap.id = v_origin.appointment_id
		FOR SHARE;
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
