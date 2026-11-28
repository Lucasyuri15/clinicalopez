-- Cobrança (Fase 5A): trocar a forma de atendimento (particular <-> convênio do paciente) em
-- appointment_prices. Até aqui a tabela era só INSERT/SELECT (0025: o valor é copiado ao agendar e não
-- se edita). Agora admin e recepção podem mudar DUAS colunas (insurance_id e price_cents), e o gatilho
-- decide tudo, porque o cliente não é confiável:
--   - só admin e recepção; appointment_id e created_at não mudam (42501);
--   - só em atendimento vivo: Cancelada e Falta recusam (23514); Realizada, Agendada e Confirmada passam;
--   - NENHUM pagamento valendo no atendimento (23514): trocar o convênio de um atendimento já pago
--     deixaria o pagamento sem o valor que o originou. Valendo = não desfeito, não devolvido e sem
--     destino de transferência vivo (a definição do gatilho de insert, 0049/0050). O gatilho toma a
--     MESMA trava por atendimento do insert (pg_advisory_xact_lock) antes de olhar, para serializar com
--     um pagamento novo no mesmo atendimento;
--   - o convênio novo é nulo (particular) ou o do cadastro privado do paciente, ATIVO e não removido;
--   - o valor é RECALCULADO pelo catálogo vigente (service_prices não removido do serviço do
--     atendimento): o valor enviado é ignorado. Particular sem valor no catálogo recusa (23514);
--     convênio sem valor fica com valor nulo (é o que o agendamento já faz).
-- O status do atendimento e os pagamentos são lidos com SELECT simples, sem FOR SHARE/FOR UPDATE: a
-- trava de linha passa pela política de UPDATE de appointments, que não alcança a recepção em
-- Realizada, Cancelada e Falta (ver 0049). A RLS de patient_private, insurances e service_prices é a de
-- quem altera (admin e recepção leem; função SECURITY INVOKER).
GRANT UPDATE (insurance_id, price_cents) ON TABLE public.appointment_prices TO authenticated;--> statement-breakpoint

CREATE POLICY appointment_prices_update_staff ON public.appointment_prices
	FOR UPDATE TO authenticated
	USING (
		(SELECT app.current_app_role()) IN ('admin', 'reception')
		AND EXISTS (
			SELECT 1 FROM public.appointments AS ap
			WHERE ap.id = appointment_prices.appointment_id
		)
	)
	WITH CHECK (
		(SELECT app.current_app_role()) IN ('admin', 'reception')
		AND EXISTS (
			SELECT 1 FROM public.appointments AS ap
			WHERE ap.id = appointment_prices.appointment_id
		)
	);--> statement-breakpoint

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
REVOKE ALL ON FUNCTION app.appointment_prices_guard_update() FROM PUBLIC, anon, authenticated;--> statement-breakpoint
CREATE TRIGGER appointment_prices_guard_update
	BEFORE UPDATE ON public.appointment_prices
	FOR EACH ROW EXECUTE FUNCTION app.appointment_prices_guard_update();
