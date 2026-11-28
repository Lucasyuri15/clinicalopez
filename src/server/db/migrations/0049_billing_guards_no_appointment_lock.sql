-- Cobrança (Fase 5A): os gatilhos de appointment_payments (0047 e 0048) deixam de ler o atendimento com
-- FOR SHARE. A trava de linha, mesmo FOR SHARE, exige o privilégio UPDATE e passa pela política de UPDATE
-- da tabela (USING); a política da recepção em appointments só alcança Agendada e Confirmada (0025:
-- Cancelada, Falta e Realizada são terminais para ela). Com a trava, a recepção "não enxergava" o
-- atendimento Cancelado, em Falta ou Realizado, e não conseguia registrar, devolver nem transferir
-- justamente neles (42501 ou 23514 sem motivo). A leitura simples continua respeitando a RLS (a
-- recepção enxerga todos os atendimentos de profissional não removido). O que se perde é só a trava
-- contra uma mudança de status no meio da transação: cancelar logo depois de pagar é o fluxo normal
-- (o pagamento então é devolvido ou transferido) e corrigir Falta para Realizada é só do admin. A origem
-- da transferência continua lida com FOR UPDATE (a política de UPDATE de appointment_payments vale
-- para admin e recepção), e a trava por atendimento (pg_advisory_xact_lock) continua serializando os
-- pedidos do mesmo atendimento. O resto das duas funções é o das migrações anteriores.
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
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.appointment_payments_guard_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
	v_uid uuid := (SELECT auth.uid());
	v_role public.user_role;
	v_today date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
	v_undo boolean;
	v_refund boolean;
	v_status text;
BEGIN
	IF v_uid IS NULL THEN
		RETURN NEW;
	END IF;
	v_role := app.current_app_role();
	IF v_role IS NULL OR v_role NOT IN ('admin', 'reception') THEN
		RAISE EXCEPTION 'payment: not allowed' USING ERRCODE = '42501';
	END IF;
	IF OLD.undone_at IS NOT NULL OR OLD.refunded_at IS NOT NULL THEN
		RAISE EXCEPTION 'payment: closed payments are locked' USING ERRCODE = '42501';
	END IF;
	IF NEW.id IS DISTINCT FROM OLD.id
		OR NEW.appointment_id IS DISTINCT FROM OLD.appointment_id
		OR NEW.amount_cents IS DISTINCT FROM OLD.amount_cents
		OR NEW.method IS DISTINCT FROM OLD.method
		OR NEW.paid_on IS DISTINCT FROM OLD.paid_on
		OR NEW.transferred_from IS DISTINCT FROM OLD.transferred_from
		OR NEW.created_by IS DISTINCT FROM OLD.created_by
		OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
		RAISE EXCEPTION 'payment: identity and values are immutable' USING ERRCODE = '42501';
	END IF;

	v_undo := NEW.undone_at IS NOT NULL OR NEW.undone_by IS NOT NULL;
	v_refund := NEW.refunded_on IS NOT NULL OR NEW.refunded_at IS NOT NULL OR NEW.refunded_by IS NOT NULL;
	IF v_undo = v_refund THEN
		RAISE EXCEPTION 'payment: exactly one end (undo or refund) per change' USING ERRCODE = '42501';
	END IF;

	IF v_undo THEN
		IF v_role <> 'admin' THEN
			RAISE EXCEPTION 'payment: only the admin can undo' USING ERRCODE = '42501';
		END IF;
		IF EXISTS (
			SELECT 1 FROM public.appointment_payments AS d
			WHERE d.transferred_from = OLD.id AND d.undone_at IS NULL
		) THEN
			RAISE EXCEPTION 'payment: the payment has a live transfer destination' USING ERRCODE = '23514';
		END IF;
		NEW.undone_at := now();
		NEW.undone_by := v_uid;
	ELSE
		SELECT ap.status INTO v_status
		FROM public.appointments AS ap
		WHERE ap.id = OLD.appointment_id;
		IF NOT FOUND OR v_status NOT IN ('cancelled', 'no_show') THEN
			RAISE EXCEPTION 'payment: only cancelled or no-show appointments can be refunded' USING ERRCODE = '23514';
		END IF;
		IF EXISTS (
			SELECT 1 FROM public.appointment_payments AS d
			WHERE d.transferred_from = OLD.id AND d.undone_at IS NULL
		) THEN
			RAISE EXCEPTION 'payment: the payment has a live transfer destination' USING ERRCODE = '23514';
		END IF;
		IF NEW.refunded_on IS NULL OR NEW.refunded_on > v_today THEN
			RAISE EXCEPTION 'payment: the refund date is required and cannot be in the future' USING ERRCODE = '23514';
		END IF;
		NEW.refunded_at := now();
		NEW.refunded_by := v_uid;
	END IF;
	RETURN NEW;
END
$$;
