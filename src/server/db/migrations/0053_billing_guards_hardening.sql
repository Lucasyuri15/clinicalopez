-- Cobrança (Fase 5A), revisão final: três endurecimentos nos gatilhos de BEFORE UPDATE. Nada de
-- tabela, política ou privilégio muda; as funções são recriadas com o corpo da versão vigente
-- (0050 e 0051) e SÓ o que está dito abaixo é novo.
--
-- 1) Desfazer o DESTINO de uma transferência reabre a origem como pagamento particular válido. Além
--    de "nenhum outro pagamento valendo no atendimento da origem" (0050), agora a origem só reabre se
--    o atendimento dela AINDA é particular e AINDA tem o valor do pagamento. Caminho que a 0050
--    deixava passar: a origem O (Falta) é transferida para D; o admin corrige a Falta para Realizada;
--    a recepção troca o atendimento para convênio (a 0051 aceita: O não vale) ou o reprecifica
--    (particular -> convênio -> particular a outro valor); o admin desfaz D e O voltava a valer como
--    pagamento PARTICULAR num atendimento de convênio ou de outro valor, sem tela que o corrija.
--    Recusa com 23505, como a do outro pagamento valendo (o app mostra a mesma razão, `replaced`). A
--    leitura de appointment_prices vem DEPOIS da trava por atendimento (a ordem da 0052).
-- 2) Devolução datada ANTES do pagamento (23514): o pagamento encerrado não muda mais, então uma
--    devolução com data anterior à do pagamento não teria correção.
-- 3) Trocar a forma de atendimento para o pagador que o atendimento JÁ tem (23514): a troca
--    recalcula o valor pelo catálogo de hoje, e trocar "para o mesmo" repreçaria o atendimento
--    marcado (o valor copiado ao agendar não muda com o catálogo). A checagem fica depois das de
--    status e de pagamento valendo, para essas razões continuarem a valer primeiro.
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
	v_origin_appointment uuid;
	v_origin_amount integer;
	v_origin_insurance uuid;
	v_origin_price integer;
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
		-- Desfazer um DESTINO reabre a origem. Se o atendimento da origem já foi cobrado de novo (ex.: a
		-- Falta foi corrigida para Realizada e recebeu um pagamento novo), a origem voltaria a valer ao lado
		-- dele: duas cobranças valendo. A mesma trava do insert serializa com um pagamento novo nesse atendimento.
		-- E a origem só reabre se o atendimento dela continua particular e com o valor do pagamento.
		IF OLD.transferred_from IS NOT NULL THEN
			SELECT o.appointment_id, o.amount_cents INTO v_origin_appointment, v_origin_amount
			FROM public.appointment_payments AS o
			WHERE o.id = OLD.transferred_from;
			IF FOUND THEN
				PERFORM pg_advisory_xact_lock(hashtextextended('appointment-payment:' || v_origin_appointment::text, 0));
				IF EXISTS (
					SELECT 1 FROM public.appointment_payments AS p
					WHERE p.appointment_id = v_origin_appointment
						AND p.id <> OLD.transferred_from
						AND p.undone_at IS NULL
						AND p.refunded_at IS NULL
						AND NOT EXISTS (
							SELECT 1 FROM public.appointment_payments AS d
							WHERE d.transferred_from = p.id AND d.undone_at IS NULL
						)
				) THEN
					RAISE EXCEPTION 'payment: undoing this transfer would reopen a payment next to a newer live one' USING ERRCODE = '23505';
				END IF;
				SELECT pr.insurance_id, pr.price_cents
				INTO v_origin_insurance, v_origin_price
				FROM public.appointment_prices AS pr
				WHERE pr.appointment_id = v_origin_appointment;
				IF NOT FOUND
					OR v_origin_insurance IS NOT NULL
					OR v_origin_price IS DISTINCT FROM v_origin_amount THEN
					RAISE EXCEPTION 'payment: the origin appointment is no longer private or no longer has the payment value' USING ERRCODE = '23505';
				END IF;
			END IF;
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
		IF NEW.refunded_on < OLD.paid_on THEN
			RAISE EXCEPTION 'payment: the refund date cannot be before the payment date' USING ERRCODE = '23514';
		END IF;
		NEW.refunded_at := now();
		NEW.refunded_by := v_uid;
	END IF;
	RETURN NEW;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.appointment_payments_guard_update() FROM PUBLIC, anon, authenticated;--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.appointment_prices_guard_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
	v_uid uuid := (SELECT auth.uid());
	v_role public.user_role;
	v_status text;
	v_patient uuid;
	v_service uuid;
	v_patient_insurance uuid;
	v_price integer;
BEGIN
	IF v_uid IS NULL THEN
		RETURN NEW;
	END IF;
	v_role := app.current_app_role();
	IF v_role IS NULL OR v_role NOT IN ('admin', 'reception') THEN
		RAISE EXCEPTION 'price: not allowed' USING ERRCODE = '42501';
	END IF;
	IF NEW.appointment_id IS DISTINCT FROM OLD.appointment_id
		OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
		RAISE EXCEPTION 'price: identity is immutable' USING ERRCODE = '42501';
	END IF;

	PERFORM pg_advisory_xact_lock(hashtextextended('appointment-payment:' || NEW.appointment_id::text, 0));

	SELECT ap.status, ap.patient_id, ap.service_id INTO v_status, v_patient, v_service
	FROM public.appointments AS ap
	WHERE ap.id = NEW.appointment_id;
	IF NOT FOUND THEN
		RAISE EXCEPTION 'price: not allowed' USING ERRCODE = '42501';
	END IF;
	IF v_status IN ('cancelled', 'no_show') THEN
		RAISE EXCEPTION 'price: the payer of a cancelled or no-show appointment cannot change' USING ERRCODE = '23514';
	END IF;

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
		RAISE EXCEPTION 'price: the appointment has a live payment' USING ERRCODE = '23514';
	END IF;

	-- "Trocar" para o pagador que o atendimento já tem só o reprecificaria pelo catálogo de hoje.
	IF NEW.insurance_id IS NOT DISTINCT FROM OLD.insurance_id THEN
		RAISE EXCEPTION 'price: the appointment already has this payer' USING ERRCODE = '23514';
	END IF;

	IF NEW.insurance_id IS NOT NULL THEN
		SELECT pp.insurance_id INTO v_patient_insurance
		FROM public.patient_private AS pp
		WHERE pp.patient_id = v_patient;
		IF NOT FOUND OR v_patient_insurance IS DISTINCT FROM NEW.insurance_id THEN
			RAISE EXCEPTION 'price: the insurance is not the patient insurance' USING ERRCODE = '23514';
		END IF;
		IF NOT EXISTS (
			SELECT 1 FROM public.insurances AS i
			WHERE i.id = NEW.insurance_id AND i.active AND i.deleted_at IS NULL
		) THEN
			RAISE EXCEPTION 'price: the insurance is inactive or removed' USING ERRCODE = '23514';
		END IF;
	END IF;

	SELECT sp.price_cents INTO v_price
	FROM public.service_prices AS sp
	WHERE sp.service_id = v_service
		AND sp.insurance_id IS NOT DISTINCT FROM NEW.insurance_id
		AND sp.deleted_at IS NULL;
	IF NOT FOUND AND NEW.insurance_id IS NULL THEN
		RAISE EXCEPTION 'price: the service has no private price in the catalog' USING ERRCODE = '23514';
	END IF;
	NEW.price_cents := v_price;
	RETURN NEW;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.appointment_prices_guard_update() FROM PUBLIC, anon, authenticated;
