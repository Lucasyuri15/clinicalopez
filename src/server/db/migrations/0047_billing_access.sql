-- Cobrança (Fase 5A): grants mínimos, políticas e gatilhos de appointment_payments. A tabela, as chaves
-- e os CHECKs vêm da 0046 (gerada pelo drizzle-kit, que não modela política nem gatilho: por isso
-- estão aqui, à mão).
--
-- DADO FINANCEIRO. Quem lê e quem grava: admin e recepção (papel vindo de app.current_app_role(), que lê
--   profiles: ativo e não removido, não do JWT). NENHUMA política para o PROFISSIONAL: ele nunca vê
--   pagamento nem sabe que há cobrança (a RLS é por linha e os três perfis são o mesmo papel de banco,
--   por isso o pagamento é tabela própria; o valor copiado do atendimento já é de appointment_prices,
--   também sem política para ele: 0025). Quem não tem perfil, está inativo/removido ou só tem `aal1` não
--   lê nem grava nada. A política RESTRICTIVE de aal2 vale para tudo (modelo: 0003, 0025 e 0040).
-- Sem DELETE e sem TRUNCATE para ninguém: errar o lançamento é DESFAZER (só o admin); devolver o dinheiro
--   ao paciente é DEVOLVER. O UPDATE existe só por coluna e só nas colunas de fim.
--
-- "PAGAMENTO VALENDO" = não desfeito, não devolvido e sem DESTINO vivo (outro pagamento, não desfeito,
-- com transferred_from = id dele). A regra "um pagamento valendo por atendimento" é do GATILHO DE INSERT,
-- não de índice único (decisão R11): a origem de uma transferência continua aberta no atendimento
-- antigo; se o admin corrigir aquela Falta para Realizada, o atendimento volta a ser cobrável e um
-- índice único o impediria. O gatilho serializa os pedidos do mesmo atendimento com
-- pg_advisory_xact_lock e levanta 23505 (o app traduz em "já pago").
--
-- Erros dos gatilhos: 42501 (sem permissão ou mudança proibida) e 23514 (regra de negócio), sempre com
-- texto fixo, sem dado do paciente. SECURITY INVOKER e search_path vazio. O dono do banco e a manutenção
-- (sem auth.uid()) não são restringidos. Os gatilhos disparam ANTES do WITH CHECK da política, então
-- eles mesmos recusam com 42501 quem não pode (sem revelar o que a pessoa não enxerga).

-- Decisão R11: o índice único parcial da 0046 sai; entra um índice comum para as buscas por atendimento.
DROP INDEX public.appointment_payments_open_uq;--> statement-breakpoint
CREATE INDEX appointment_payments_appointment_idx ON public.appointment_payments (appointment_id);--> statement-breakpoint

-- Grants mínimos (modelo: 0040). service_role (chave secret, com BYPASSRLS) não altera nem apaga.
REVOKE ALL ON TABLE public.appointment_payments FROM PUBLIC, anon, authenticated;--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE public.appointment_payments TO authenticated;--> statement-breakpoint
GRANT UPDATE (undone_at, undone_by, refunded_on, refunded_at, refunded_by) ON TABLE public.appointment_payments TO authenticated;--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
	ON TABLE public.appointment_payments FROM service_role;--> statement-breakpoint

CREATE POLICY appointment_payments_select_staff ON public.appointment_payments
	FOR SELECT TO authenticated
	USING ((SELECT app.current_app_role()) IN ('admin', 'reception'));--> statement-breakpoint
CREATE POLICY appointment_payments_insert_staff ON public.appointment_payments
	FOR INSERT TO authenticated
	WITH CHECK (
		(SELECT app.current_app_role()) IN ('admin', 'reception')
		AND created_by = (SELECT auth.uid())
	);--> statement-breakpoint
-- O gatilho decide o resto (quem desfaz, o que muda, o pagamento já encerrado).
CREATE POLICY appointment_payments_update_staff ON public.appointment_payments
	FOR UPDATE TO authenticated
	USING ((SELECT app.current_app_role()) IN ('admin', 'reception'))
	WITH CHECK ((SELECT app.current_app_role()) IN ('admin', 'reception'));--> statement-breakpoint

-- aal2: a URL e a chave publishable são públicas e a Data API aceita um JWT só de senha; a RLS também
-- exige o 2FA (modelo: 0003).
CREATE POLICY appointment_payments_require_aal2 ON public.appointment_payments
	AS RESTRICTIVE FOR ALL TO authenticated
	USING (((SELECT auth.jwt()) ->> 'aal') = 'aal2')
	WITH CHECK (((SELECT auth.jwt()) ->> 'aal') = 'aal2');--> statement-breakpoint

-- Gatilho de INSERT. Ordem: papel -> carimbos -> atendimento e valor (FOR SHARE: o atendimento não muda
-- de status nem o valor some até o fim da transação) -> só particular com valor -> trava por atendimento
-- -> um pagamento valendo por atendimento (23505) -> status do atendimento -> pagamento normal ou
-- transferência. O valor (amount_cents) é SEMPRE o copiado do atendimento: o cliente não decide.
-- Transferência: a origem é lida com FOR UPDATE (serializa dois destinos para a mesma origem).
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
	WHERE pr.appointment_id = NEW.appointment_id
	FOR SHARE;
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
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.appointment_payments_guard_insert() FROM PUBLIC, anon, authenticated;--> statement-breakpoint
CREATE TRIGGER appointment_payments_guard_insert
	BEFORE INSERT ON public.appointment_payments
	FOR EACH ROW EXECUTE FUNCTION app.appointment_payments_guard_insert();--> statement-breakpoint

-- Gatilho de UPDATE: admin e recepção; nada além das colunas de fim muda; só a partir de um pagamento
-- aberto; exatamente UM fim por vez, e quem e quando vêm do banco (o cliente não falsifica).
--   Desfazer (undone_*): SÓ o admin; recusa se houver destino vivo.
--   Devolver (refunded_*): admin ou recepção; atendimento Cancelado ou Falta; sem destino vivo; data
--   da devolução não futura (Brasília).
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
		WHERE ap.id = OLD.appointment_id
		FOR SHARE;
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
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.appointment_payments_guard_update() FROM PUBLIC, anon, authenticated;--> statement-breakpoint
CREATE TRIGGER appointment_payments_guard_update
	BEFORE UPDATE ON public.appointment_payments
	FOR EACH ROW EXECUTE FUNCTION app.appointment_payments_guard_update();
