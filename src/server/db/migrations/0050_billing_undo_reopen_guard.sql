-- Cobrança (Fase 5A): desfazer um pagamento que é DESTINO de transferência (0047/0049) passa a ser
-- recusado com 23505 quando reabriria a origem ao lado de outro pagamento valendo. Sequência: a origem O
-- (Falta) é transferida para D; o admin corrige a Falta para Realizada; a recepção registra um pagamento
-- novo P nesse atendimento (aceito, porque O não vale); o admin desfaz D: O voltaria a valer com P valendo,
-- duas cobranças no mesmo atendimento. O gatilho agora lê o atendimento da origem, toma a MESMA trava
-- por atendimento do insert (pg_advisory_xact_lock) e recusa se houver outro pagamento valendo ali (o
-- app manda desfazer antes o pagamento mais novo). O resto da função é o da 0049.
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
		IF OLD.transferred_from IS NOT NULL THEN
			SELECT o.appointment_id INTO v_origin_appointment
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
		NEW.refunded_at := now();
		NEW.refunded_by := v_uid;
	END IF;
	RETURN NEW;
END
$$;
