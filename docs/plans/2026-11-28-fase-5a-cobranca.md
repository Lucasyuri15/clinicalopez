# Fase 5A — Cobrança dos particulares: plano de implementação

> **Para agentes:** SUB-SKILL OBRIGATÓRIA: superpowers:subagent-driven-development (uma tarefa por subagente, revisão a cada tarefa). Passos com checkbox (`- [ ]`).

**Objetivo:** registrar a forma de atendimento (particular ou convênio) ao agendar e controlar o pagamento dos particulares (pendente, pago, a devolver, devolvido, usado em outro atendimento), com a tela `/financeiro`.

**Arquitetura:** a forma e o valor continuam em `appointment_prices` (uma linha por atendimento, agora sempre gravada e com troca controlada); os pagamentos ficam numa tabela nova, `appointment_payments`, com carimbos de desfeito e devolvido protegidos por gatilho; a transferência é um pagamento novo que aponta para o de origem. "Pendente", "A devolver" e "transferido" são **calculados** (função pura em `src/lib/billing/` e consultas em `src/server/billing/`), nunca gravados.

**Stack:** Next.js 16 (App Router, Server Actions), Drizzle + Postgres/Supabase com RLS, Zod, Vitest, Playwright.

**Spec:** `docs/specs/2026-11-28-fase-5a-cobranca.md` (aprovada). Executores leem a spec e o `AGENTS.md` antes da tarefa.

## Restrições globais
- Comandos: `corepack pnpm …` (o `pnpm` não está no PATH deste PC). Teste de um arquivo: `corepack pnpm exec vitest run <caminho>`.
- UI e mensagens em pt-BR; código, identificadores e commits em inglês (Conventional Commits).
- Dinheiro sempre em centavos inteiros (`formatBRL` só na exibição); datas salvas em UTC, "hoje" e datas de calendário em Brasília (`todayBR`).
- Todo acesso a dados por `withUser`; nunca importar `@/server/db/client` fora de `src/server/db/`.
- Toda Server Action exportada chama `requireRole(...)` (o `server-actions-guard.test.ts` falha sem isso).
- O **profissional nunca** recebe valor, forma, pagamento nem a existência da cobrança: nem política no banco, nem dado serializado para o cliente.
- Migrações novas a partir de **0046**; nunca editar 0024/0025 nem outra aplicada. Gatilhos: `SET search_path = ''`, `v_uid IS NULL` (dono/manutenção) passa, `REVOKE ALL ON FUNCTION … FROM PUBLIC, anon, authenticated`, erro `42501` para permissão e `23514` para regra de negócio. Toda tabela nova: `.enableRLS()`, REVOKE de `anon`/`PUBLIC`, grants mínimos, política `RESTRICTIVE` `aal2`.
- Teste de gatilho "sozinho": **tabela temporária** com os mesmos gatilhos (padrão de `clinical-attachments-rls-write.test.ts:372`), nunca `disable row level security`/`create policy` na tabela real.
- Testes de dados que commitam usam **dias exclusivos**: esta fase usa **julho de 2031** (`2031-07-07` a `2031-07-11`).
- Resultado de gravação é **valor** (`{ ok: false, reason }`), nunca o erro do banco; erro inesperado passa por `withoutQueryDetails`.
- Mensagens fixas da spec: "Este serviço não tem valor particular cadastrado. Peça ao administrador para cadastrar."
- Formas de pagamento (códigos → rótulos): `cash` Dinheiro, `pix` PIX, `debit_card` Cartão de débito, `credit_card` Cartão de crédito.
- Nunca rodar dois e2e, nem dois arquivos de teste de dados que commitam, ao mesmo tempo (mesmo Supabase dev).

## Foco da revisão (o que a spec implica e pode morder)
1. **Duplo clique em "Registrar pagamento"**: o segundo pedido bate no índice único e volta `already-paid` com mensagem, nunca erro 500. → teste em T6 (`registerPayment twice returns already-paid`).
2. **Pagar um atendimento que outra aba acabou de cancelar**: recusado (`changed`), sem pagamento gravado. → teste em T3 (gatilho lê o status com `FOR SHARE`) e T6.
3. **Particular de R$ 0,00** (o catálogo aceita 0): situação "sem cobrança", pagamento recusado. → testes em T1 (`chargeSituation` com preço 0) e T3 (insert recusado).
4. **Convênio do paciente removido ou inativado depois do agendamento**: o atendimento mantém o convênio; trocar para esse convênio é recusado; o padrão vira Particular. → testes em T4 e T5.
5. **Totais de "Recebidos" com transferência e desfazer em cadeia**: o dinheiro conta uma vez; desfazer o destino devolve a origem a "A devolver" sem duplicar. → testes em T1 (`receivedTotals`) e T6 (consulta).

---

### Task 1: Regras puras da cobrança

**Files:**
- Create: `src/lib/billing/methods.ts`, `src/lib/billing/situation.ts`, `src/lib/billing/schemas.ts`, `src/lib/billing/filters.ts`
- Test: `src/lib/billing/situation.test.ts`, `src/lib/billing/schemas.test.ts`, `src/lib/billing/filters.test.ts`

**Interfaces:**
- Produces:
  - `PAYMENT_METHODS = ["cash","pix","debit_card","credit_card"] as const`; `type PaymentMethod`; `PAYMENT_METHOD_LABELS: Record<PaymentMethod,string>`.
  - `type PaymentRecord = { id: string; appointmentId: string; amountCents: number; method: PaymentMethod; paidOn: string; undoneAt: Date|null; refundedOn: string|null; transferredFrom: string|null }`.
  - `type Payer = { insuranceId: string|null; insuranceName: string|null; priceCents: number|null }`.
  - `livePayment(payments: PaymentRecord[]): PaymentRecord | null` — o pagamento "aberto" do atendimento: não desfeito, não devolvido e **sem destino vivo** (nenhum outro `PaymentRecord` não desfeito com `transferredFrom === p.id`). A lista recebida pode incluir destinos de outros atendimentos.
  - `type ChargeSituation = { kind: "none" } | { kind: "insurance" } | { kind: "pending"; due: boolean } | { kind: "paid"; payment: PaymentRecord } | { kind: "to-refund"; payment: PaymentRecord }`.
  - `chargeSituation(input: { status: AppointmentStatus; payer: Payer|null; live: PaymentRecord|null }): ChargeSituation`.
  - `receivedTotals(rows: { amountCents: number; method: PaymentMethod; paidOn: string; refundedOn: string|null; counts: boolean }[], period: { from: string; to: string }): { inCents: number; refundedCents: number; netCents: number; byMethod: Record<PaymentMethod, number> }` — `counts` vem da consulta (falso para origem com destino vivo e para desfeito).
  - Zod: `registerPaymentSchema(today: string)` → `{ appointmentId, method: PaymentMethod, paidOn: string }`; `refundPaymentSchema(today)` → `{ paymentId, refundedOn }`; `transferPaymentSchema` → `{ paymentId, targetAppointmentId }`; `undoPaymentSchema` → `{ paymentId }`; `changePayerSchema` → `{ appointmentId, payer: "particular" | "insurance" }`. Datas `AAAA-MM-DD` reais (`isRealDate`), **não futuras** em relação a `today`; ids `z.guid()`. Mensagens pt-BR fixas, sem repetir o valor digitado.
  - `PAYER_CHOICES = ["default","particular","insurance"] as const`; `type PayerChoice`.
  - `parseFinanceFilters(params: Record<string,string|string[]|undefined>, today: string): { tab: "pendentes"|"devolver"|"recebidos"; from: string|null; to: string|null; professionalId: string|null }` e `financeHref(filters): string`. Padrões: aba `pendentes`; em `recebidos` sem período → primeiro e último dia do mês de `today`; em `pendentes`/`devolver` sem período → `null` (sem corte). Parâmetros na URL: `aba`, `de`, `ate`, `profissional` (como `src/lib/waitlist/filters.ts`).

- [ ] **Step 1: Testes que falham**
  - `situation.test.ts`, um caso por linha da tabela da spec: `scheduled`/`confirmed` sem pagamento → `{kind:"pending", due:false}`; `done` sem pagamento → `{kind:"pending", due:true}`; `done` com pagamento → `paid`; `cancelled`/`no_show` sem pagamento → `none`; `cancelled`/`no_show` com pagamento → `to-refund`; payer com `insuranceId` → `insurance` (qualquer status); `payer` nulo (atendimento antigo) → `none`; **particular com `priceCents: 0` → `none`**.
  - `livePayment`: desfeito não conta; devolvido não conta; origem com destino vivo não conta; origem cujo destino foi desfeito volta a contar.
  - `receivedTotals`: pagamento no período entra; devolvido entra em `in` (pela `paidOn`) e em `refunded` (pela `refundedOn`, se no período); `counts:false` fica fora; `byMethod` soma só `in`; `net = in - refunded`. Caso de cadeia: origem `counts:false` + destino `counts:true` com mesma data/valor → conta uma vez.
  - `schemas.test.ts`: data futura recusada ("A data não pode ser no futuro."); data inexistente (`2031-02-30`) recusada; método fora da lista recusado; id inválido recusado.
  - `filters.test.ts`: padrões acima; `profissional` inválido cai no padrão; `financeHref` ida e volta.
- [ ] **Step 2:** `corepack pnpm exec vitest run src/lib/billing` → FALHA (módulos não existem).
- [ ] **Step 3:** implementar os quatro módulos com as assinaturas acima (puros, sem `server-only`).
- [ ] **Step 4:** mesmo comando → PASSA; `corepack pnpm lint` e `corepack pnpm typecheck` limpos.
- [ ] **Step 5:** commit `feat(billing): add pure charge rules, schemas and finance filters`.

---

### Task 2: Schema e migração gerada (0046)

**Files:**
- Modify: `src/server/db/schema.ts` (`appointmentPrices` ~l.691; nova `appointmentPayments` logo depois)
- Create (gerado): `src/server/db/migrations/0046_billing.sql` e `meta/0046_snapshot.json`, entrada no `_journal.json`
- Test: `src/server/db/billing-schema.test.ts`

**Interfaces:**
- Produces (Drizzle):
  - `appointmentPrices.priceCents` passa a **aceitar nulo**; novo `check("appointment_prices_particular_price_check", sql\`${t.insuranceId} is not null or ${t.priceCents} is not null\`)`.
  - `appointmentPayments` (`appointment_payments`): `id` uuid PK `defaultRandom`; `appointmentId` uuid notNull FK `appointments.id` restrict; `amountCents` integer notNull, CHECK `between 1 and 10000000`; `method` text notNull, CHECK in (`cash`,`pix`,`debit_card`,`credit_card`); `paidOn` date notNull, CHECK `between '2000-01-01' and '2100-12-31'`; `transferredFrom` uuid FK `appointment_payments.id` restrict (nulo = pagamento normal); `createdBy` uuid default `auth.uid()` FK profiles; `createdAt` timestamptz `defaultNow`; `undoneAt`/`undoneBy` (FK profiles); `refundedOn` date, `refundedAt` timestamptz, `refundedBy` (FK profiles).
  - CHECKs: `(undone_at is null) = (undone_by is null)`; `(refunded_at is null) = (refunded_by is null) and (refunded_at is null) = (refunded_on is null)`; `undone_at is null or refunded_at is null` (no máximo um fim); `transferred_from is distinct from id`.
  - Índices: **único parcial** `appointment_payments_open_uq` em `(appointment_id)` where `undone_at is null and refunded_at is null`; **único parcial** `appointment_payments_transfer_uq` em `(transferred_from)` where `transferred_from is not null and undone_at is null`; `appointment_payments_paid_on_idx` em `(paid_on)`.
  - `.enableRLS()`.
- Nota: com o índice `open_uq`, a **origem** de uma transferência continua "aberta" no atendimento cancelado (é o único pagamento dele); o destino é aberto no atendimento novo. Correto: a origem só deixa de valer pelo destino vivo (calculado).

- [ ] **Step 1: Teste que falha** `billing-schema.test.ts` (`describe.skipIf(!hasDb)`, conexão de dono, transação revertida): consulta `information_schema`/`pg_indexes` e espera a tabela, os dois índices únicos parciais e `appointment_prices.price_cents` `is_nullable = 'YES'`.
- [ ] **Step 2:** `corepack pnpm exec vitest run src/server/db/billing-schema.test.ts` → FALHA.
- [ ] **Step 3:** editar `schema.ts`; `corepack pnpm db:generate --name=billing`; conferir que o SQL gerado só cria a tabela, os CHECKs, índices, FKs, `ENABLE ROW LEVEL SECURITY` e o `DROP NOT NULL` + CHECK em `appointment_prices` (nada mais); `corepack pnpm db:migrate` (aplica só no dev; recusa outro projeto).
- [ ] **Step 4:** teste do Step 1 → PASSA; `corepack pnpm typecheck` (o código que lê `priceCents` como `number` vai acusar: ajustar só a tipagem mínima para compilar, sem mudar comportamento; a regra nova vem na T5).
- [ ] **Step 5:** commit `feat(db): add appointment payments table and nullable insurance price`.

---

### Task 3: Acesso e gatilhos de `appointment_payments` (0047)

**Files:**
- Create: `src/server/db/migrations/0047_billing_access.sql` (`corepack pnpm db:generate --custom --name=billing_access`)
- Create: `src/server/db/billing-rls-fixture.ts`
- Test: `src/server/db/billing-rls.test.ts` (leitura), `src/server/db/billing-rls-write.test.ts` (escrita e gatilhos)

**Interfaces:**
- Consumes: tabela da T2; `seedAgenda` de `appointments-rls-fixture.ts`; `createRlsHarness`, `attempt` de `rls-harness.ts`.
- Produces (SQL):
  - Grants: `REVOKE ALL … FROM PUBLIC, anon, authenticated`; `GRANT SELECT, INSERT` e `GRANT UPDATE (undone_at, undone_by, refunded_on, refunded_at, refunded_by)` a `authenticated`; `REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER … FROM service_role`. **Sem DELETE.**
  - Políticas: `appointment_payments_select_staff` (SELECT, papel `admin`/`reception`); `appointment_payments_insert_staff` (INSERT, mesmo papel, `WITH CHECK created_by = auth.uid()`); `appointment_payments_update_staff` (UPDATE, mesmo papel); `appointment_payments_require_aal2` RESTRICTIVE. Profissional: **nenhuma**.
  - **(Decisão R11, durante a execução)** a 0047 **remove o índice único `appointment_payments_open_uq`** da 0046 e cria um índice comum em `(appointment_id)`. Motivo: a origem de uma transferência continua aberta no atendimento antigo; se o admin corrigir aquela Falta para Realizada, o atendimento volta a Pendente (spec) e o índice impediria o pagamento novo. A regra "um pagamento valendo por atendimento" passa ao gatilho de insert: `pg_advisory_xact_lock(hashtextextended('appointment-payment:' || appointment_id, 0))` serializa os pedidos do mesmo atendimento e, se já existir pagamento **valendo** (não desfeito, não devolvido e sem destino vivo), levanta **`23505`** (o app traduz em `already-paid`). O índice `appointment_payments_transfer_uq` fica.
  - `app.appointment_payments_guard_insert()` (BEFORE INSERT): papel admin/recepção (senão 42501); carimba `created_by := auth.uid()`, `created_at := now()`; exige `undone_*`/`refunded_*` nulos; lê o atendimento com **`FOR SHARE`** e a linha de `appointment_prices` com **`FOR SHARE`**; exige particular (`insurance_id is null`) com `price_cents > 0` (senão 23514); força `NEW.amount_cents := price_cents`.
    - Pagamento normal (`transferred_from is null`): atendimento em `scheduled`/`confirmed`/`done` (senão 23514); `paid_on <= (now() at time zone 'America/Sao_Paulo')::date` (senão 23514).
    - Transferência: lê a origem com **`FOR UPDATE`**; origem não desfeita e não devolvida, **sem destino vivo**, atendimento da origem em `cancelled`/`no_show`, **mesmo paciente** do destino, `origem.amount_cents = price_cents` do destino; destino em `scheduled`/`confirmed`/`done`; copia `NEW.method := origem.method`, `NEW.paid_on := origem.paid_on`. Qualquer falha: 23514.
  - `app.appointment_payments_guard_update()` (BEFORE UPDATE): nada além das colunas de fim muda (identidade e valores imutáveis: 42501); só a partir de aberto (`undone_at` e `refunded_at` nulos: senão 42501); exatamente um fim por vez.
    - Desfazer (`undone_at` preenchido): **só admin** (42501); recusa se houver destino vivo apontando para ele (23514); carimba `undone_at := now()`, `undone_by := auth.uid()`.
    - Devolver (`refunded_on` preenchido): admin ou recepção; atendimento (lido com `FOR SHARE`) em `cancelled`/`no_show` (23514); sem destino vivo (23514); `refunded_on` não futuro em Brasília (23514); carimba `refunded_at := now()`, `refunded_by := auth.uid()`.
  - Gatilhos `appointment_payments_guard_insert`/`_guard_update`; `REVOKE ALL ON FUNCTION` das duas.
- Fixture `seedBilling(tx, ids, label)` → `{ professionalA, patient1, patient2, serviceId, apScheduled, apConfirmed, apDone, apCancelled, apNoShow, apOtherPatient, apInsurance, apZero, apTarget }` (atendimentos de julho de 2031 com linha em `appointment_prices`: particular R$ 100,00, exceto `apInsurance` com convênio e `apZero` com R$ 0; `apTarget` do mesmo paciente de `apCancelled`, particular R$ 100,00) e um pagamento aberto já pago em `apCancelled` (`paymentToRefund`) e um em `apDone` (`paymentPaid`), inseridos como dono.

- [ ] **Step 1: Testes que falham**
  - `billing-rls.test.ts` (`harness.shared(seedBilling)`): admin e recepção leem os pagamentos da fixture; **profissional lê zero linhas** de `appointment_payments` e de `appointment_prices`; `aal1` lê zero.
  - `billing-rls-write.test.ts`:
    - `registers a payment as reception` (insert em `apScheduled` com `amount_cents: 1` → linha gravada com `amount_cents = 10000` e `created_by = recepção`).
    - `professional cannot insert` → `"42501"`; `aal1` → `"42501"`.
    - `refuses payment on cancelled or no_show` → `"23514"`; `refuses insurance and zero-price appointments` → `"23514"`; `refuses future paid_on` → `"23514"`.
    - `second open payment is refused` (`apDone` já pago) → `"23505"`.
    - `no_show corrected to done after transfer accepts a new payment` (origem transferida num atendimento que o dono muda de `no_show` para `done`: o insert de um pagamento normal nele é aceito).
    - `reception cannot undo` → `"42501"`; `admin undoes` (carimbos vindos do banco); `cannot touch an undone payment` → `"42501"`; `amount and method are immutable` → `"42501"`.
    - `refund only when appointment is cancelled or no_show` (`paymentPaid` → `"23514"`; `paymentToRefund` → ok).
    - Transferência: `transfers to same-patient particular target with same price` (destino nasce com método e data da origem); recusas `"23514"` para alvo de outro paciente, alvo com valor diferente, alvo cancelado, origem em atendimento vivo, origem já com destino vivo; `undo destination reopens origin` (depois de desfazer o destino, um novo destino é aceito); `cannot undo or refund an origin with live destination` → `"23514"`.
    - `no DELETE privilege` → `"42501"`.
  - Para os casos que exigem gatilho "sozinho", usar tabela temporária (padrão citado nas Restrições).
- [ ] **Step 2:** `corepack pnpm exec vitest run src/server/db/billing-rls` → FALHA.
- [ ] **Step 3:** escrever `0047_billing_access.sql` no estilo da 0040/0041 (cabeçalho pt-BR, `;--> statement-breakpoint`); `corepack pnpm db:migrate`.
- [ ] **Step 4:** testes → PASSAM; rodar também `src/server/db/appointments-rls.test.ts` (nada quebrou).
- [ ] **Step 5:** commit `feat(db): add payment access rules and guard triggers`.

---

### Task 4: Trocar a forma de atendimento no banco (0051)

**Files:**
- Create: `src/server/db/migrations/0051_appointment_payer_change.sql` (custom)
- Modify: `src/server/db/billing-rls-fixture.ts` (paciente com convênio ativo; convênio inativo)
- Test: `src/server/db/billing-payer-rls.test.ts`

**Interfaces:**
- Produces (SQL): `GRANT UPDATE (insurance_id, price_cents) ON appointment_prices TO authenticated`; política `appointment_prices_update_staff` (admin/recepção, atendimento visível); gatilho `app.appointment_prices_guard_update()` (BEFORE UPDATE):
  - papel admin/recepção (42501); `appointment_id` e `created_at` imutáveis (42501);
  - atendimento (leitura simples, sem `FOR SHARE`: ver decisão R12 no ledger) não está `cancelled`/`no_show` (23514);
  - **nenhum pagamento aberto** no atendimento (23514);
  - `NEW.insurance_id` é nulo ou igual ao `patient_private.insurance_id` do paciente, com o convênio ativo e não removido (23514);
  - **recalcula** `NEW.price_cents` pelo catálogo vigente (`service_prices` não removido do serviço + convênio/particular); particular sem preço → 23514; convênio sem preço → `NULL`. O valor enviado pelo cliente é ignorado.
- Interface de fixture: `seedBilling` passa a devolver também `patientWithInsurance`, `insuranceActive`, `insuranceInactive`, `apParticularOfInsured` (particular, paciente com convênio).

- [ ] **Step 1: Testes que falham** (`billing-payer-rls.test.ts`): `reception switches particular to patient insurance` (preço recalculado do catálogo; valor enviado ignorado); `switch back to particular recalculates`; recusas `"23514"`: com pagamento aberto, atendimento cancelado, atendimento com falta, convênio que não é o do paciente, convênio inativo, particular sem preço no catálogo; `professional cannot update` → `"42501"`.
- [ ] **Step 2:** `corepack pnpm exec vitest run src/server/db/billing-payer-rls.test.ts` → FALHA.
- [ ] **Step 3:** escrever a 0051; `corepack pnpm db:migrate`.
- [ ] **Step 4:** testes → PASSAM.
- [ ] **Step 5:** commit `feat(db): allow staff to switch an appointment payer under guard`.

---

### Task 5: Forma de atendimento ao agendar (servidor)

**Files:**
- Modify: `src/server/appointments/mutations.ts` (`resolvePrice` → `resolvePayer`; `BookingContext`; `loadBookingContext`; `insertOccurrence`; `createAppointment`), `src/server/appointments/series-mutations.ts` (`createSeries`, `renewSeries`), `src/server/waitlist/book.ts`, `src/server/appointments/messages.ts`, `src/lib/appointments/schemas.ts` (`createAppointmentSchema`, `createSeriesSchema`), `src/server/appointments/actions.ts` (`CREATE_FIELDS`), `src/server/appointments/series-actions.ts`
- Test: `src/server/db/appointments-data.test.ts`, `src/server/db/appointment-series-data.test.ts` (nome real do arquivo de séries), `src/server/db/waitlist-book-data.test.ts` (ou o arquivo de dados da espera existente), `src/lib/appointments/schemas.test.ts`

**Interfaces:**
- Consumes: `PayerChoice` (T1); coluna nula da T2.
- Produces:
  - `AppointmentFailure` ganha `"no-price"`; `FAILURE_MESSAGES["no-price"]` = "Este serviço não tem valor particular cadastrado. Peça ao administrador para cadastrar."
  - `resolvePayer(tx: Tx, input: { serviceId: string; patientId: string; choice: PayerChoice }): Promise<{ insuranceId: string|null; priceCents: number|null }>` — padrão: convênio do cadastro se ativo e não removido, senão particular; `"insurance"` sem convênio ativo → `Abort("denied")`; particular sem preço → `Abort("no-price")`; convênio sem preço → `priceCents: null`. **Não** cai mais do convênio para o preço particular.
  - `BookingContext.price` passa a `payer: { insuranceId: string|null; priceCents: number|null } | null` (nulo só com `{ price: false }`, nas prévias); `loadBookingContext(tx, input & { payer?: PayerChoice }, options)`.
  - `insertOccurrence` grava `appointment_prices` **sempre** que `ctx.payer` não é nulo.
  - `createAppointmentSchema(now)` e `createSeriesSchema()` aceitam o campo `payer` (`"default"|"particular"|"insurance"`, ausente = `"default"`) e o devolvem no resultado.
  - `renewSeries`: escolhe a forma pela sessão mais recente não cancelada da série (`appointment_prices.insurance_id`); se esse convênio não for mais o convênio ativo do paciente, usa `"default"`.
  - `bookFromWaitlist`: usa `"default"`; particular sem preço → `{ ok: false, reason: "no-price" }` com a mesma mensagem.
- [ ] **Step 1: Testes que falham** (`appointments-data.test.ts`, adaptando os casos de preço existentes por volta da l.112-211): `particular booking copies particular price`; `default uses active insurance even without insurance price` (linha com `price_cents` nulo); `particular without price is refused with no-price` (nada gravado); `insurance choice without active insurance is denied`; `inactive insurance falls back to particular`. Séries: `create series stores payer on every session`; `renew inherits payer from latest session`; `renew falls back to default when that insurance is no longer active`. Espera: `waitlist booking without particular price returns no-price`. Schemas: `payer` ausente → `"default"`; valor fora da lista recusado.
- [ ] **Step 2:** rodar os arquivos de teste acima → FALHAM.
- [ ] **Step 3:** implementar as mudanças com as assinaturas acima.
- [ ] **Step 4:** testes → PASSAM; `corepack pnpm test` inteiro verde (outros testes que dependiam do fallback convênio→particular devem ser ajustados à regra nova da spec, nunca o contrário).
- [ ] **Step 5:** commit `feat(agenda): record payer when booking and refuse particular without price`.

---

### Task 6: Servidor da cobrança (`src/server/billing/`)

**Files:**
- Create: `src/server/billing/mutations.ts`, `src/server/billing/queries.ts`, `src/server/billing/messages.ts`, `src/server/billing/actions.ts` (`"use server"`)
- Test: `src/server/db/billing-data.test.ts` (commita; julho de 2031), `src/server/billing/actions.test.ts`

**Interfaces:**
- Consumes: T1 (schemas, `livePayment`, `chargeSituation`, `receivedTotals`), T3/T4 (banco).
- Produces:
  - `type BillingFailure = "not-found" | "changed" | "already-paid" | "not-allowed" | "invalid-target" | "no-price" | "denied" | "busy"`; `BILLING_MESSAGES: Record<BillingFailure|"generic", string>` (pt-BR; ex.: `already-paid` "Este atendimento já tem pagamento registrado.", `changed` "O atendimento mudou. Atualize a página.", `invalid-target` "Escolha um atendimento do mesmo paciente, particular, ainda não pago e de mesmo valor.").
  - `type BillingResult = { ok: true; id: string } | { ok: false; reason: BillingFailure }`.
  - Mutations (todas `withUser`, uma transação, pré-checagem no app para a razão certa e o banco como barreira; 23505 → `already-paid`; 23514 → `changed` ou `invalid-target` conforme a operação; 42501 → `not-allowed`; 40P01/40001/55P03 → `busy`):
    - `registerPayment(user, { appointmentId, method, paidOn }): Promise<BillingResult>`
    - `undoPayment(user, { paymentId }): Promise<BillingResult>` (só admin; a ação confere o papel)
    - `refundPayment(user, { paymentId, refundedOn }): Promise<BillingResult>`
    - `transferPayment(user, { paymentId, targetAppointmentId }): Promise<BillingResult>` (insere o destino com `transferred_from`)
    - `changePayer(user, { appointmentId, payer }): Promise<BillingResult>` (`UPDATE appointment_prices`; o gatilho recalcula)
  - Queries (todas devolvem vazio/`null` **sem tocar no banco** se o papel for `professional`):
    - `type Charge = { appointmentId: string; payer: Payer|null; situation: ChargeSituation; history: PaymentRecord[] }`
    - `listCharges(user, role: ActorRole, appointmentIds: string[]): Promise<Record<string, Charge>>`
    - `listPending(user, role, filters: FinanceFilters): Promise<PendingRow[]>` — particular, preço > 0, status `scheduled`/`confirmed`/`done`, sem pagamento aberto; separa `due` (`done`) de futuros; período pela data do atendimento em Brasília (sem período = tudo).
    - `listToRefund(user, role, filters): Promise<RefundRow[]>` — pagamento aberto, sem destino vivo, atendimento `cancelled`/`no_show`.
    - `listReceived(user, role, filters): Promise<{ rows: ReceivedRow[]; totals: ReturnType<typeof receivedTotals> }>` — `counts` = não desfeito **e** sem destino vivo; inclui devolvidos com `refunded_on` no período.
    - `listTransferTargets(user, role, paymentId): Promise<TargetRow[]>` — atendimentos futuros ou realizados do mesmo paciente, particulares, mesmo valor, sem pagamento aberto, não cancelados nem com falta.
    - `getPayerOptions(user, role, { patientId, serviceId }): Promise<{ default: "particular"|"insurance"; particular: { priceCents: number|null }; insurance: { name: string; priceCents: number|null } | null }>`
    - Linhas (`PendingRow`, `RefundRow`, `ReceivedRow`, `TargetRow`) com: ids, data/hora do atendimento, paciente (nome), profissional (nome), serviço, valor; `ReceivedRow` também forma, `paidOn`, `refundedOn`. Limite de 500 linhas por lista, com aviso na tela.
  - Actions (cada uma `requireRole("admin","reception")`, exceto `undoPaymentAction` com `requireRole("admin")`; estado `CatalogFormState`; `revalidatePath("/agenda")` e `revalidatePath("/financeiro")` no sucesso): `registerPaymentAction`, `undoPaymentAction`, `refundPaymentAction`, `transferPaymentAction`, `changePayerAction`, `transferTargetsAction(paymentId)` e `payerOptionsAction(patientId, serviceId)` (leituras sob demanda das gavetas; devolvem dados, não estado de formulário).
- [ ] **Step 1: Testes que falham**
  - `billing-data.test.ts` (dono cria fixtures com etiqueta `[teste-cobranca xxxxxxxx]` e dias de julho de 2031; chama o código real como recepção e admin): `registerPayment twice returns already-paid`; `register on cancelled returns changed`; `cancel after payment moves it to listToRefund`; `refund removes it from listToRefund and counts in received`; `transfer moves money to target and counts once in listReceived`; `undo destination puts origin back in listToRefund`; `reception undo is not-allowed`; `listPending without period includes old dues`; `listCharges for professional returns {} and runs no query`; `changePayer with open payment returns changed`.
  - `actions.test.ts` (mocks como em `consent-actions.test.ts`): cada ação chama `requireRole` com os papéis certos; recepção em `undoPaymentAction` é barrada antes da mutation; erro de validação devolve mensagem fixa e `values`; sucesso revalida `/agenda` e `/financeiro`.
- [ ] **Step 2:** rodar os dois arquivos → FALHAM.
- [ ] **Step 3:** implementar.
- [ ] **Step 4:** testes → PASSAM; `src/server/auth/server-actions-guard.test.ts` verde.
- [ ] **Step 5:** commit `feat(billing): add payment mutations, finance queries and actions`.

---

### Task 7: Escolher a forma ao agendar (tela)

**Files:**
- Modify: `src/components/agenda/appointment-form-sheet.tsx` (`CreateForm`), `src/components/agenda/series-section.tsx` se o campo precisar aparecer no modo série
- Create: `src/components/agenda/payer-field.tsx`
- Test: `src/components/agenda/payer-field.test.tsx`

**Interfaces:**
- Consumes: `payerOptionsAction` (T6), campo `payer` dos schemas (T5).
- Produces: `PayerField({ patientId, serviceId }: { patientId: string|null; serviceId: string|null })` — busca as opções quando os dois estão escolhidos; mostra um grupo de rádio "Forma de atendimento" com "Particular — R$ X" (ou "Particular — sem valor cadastrado") e, se houver, "Convênio NOME — R$ Y" (ou "— sem valor de tabela"); pré-seleciona o padrão; envia `name="payer"` (`particular`/`insurance`). Sem paciente com convênio: mostra só o texto do valor particular e envia `particular`. Enquanto carrega: texto "Calculando valor…"; erro: "Não foi possível carregar o valor." e envia `default`.
- [ ] **Step 1: Teste que falha** (`payer-field.test.tsx`, ação mockada): sem convênio mostra só particular e o valor em BRL; com convênio mostra as duas opções com o padrão marcado; "sem valor cadastrado" aparece quando `priceCents` é nulo; o `input` enviado tem `name="payer"`.
- [ ] **Step 2:** `corepack pnpm exec vitest run src/components/agenda/payer-field.test.tsx` → FALHA.
- [ ] **Step 3:** implementar e encaixar no `CreateForm` (agendamento único e série) depois de paciente e serviço.
- [ ] **Step 4:** teste → PASSA; lint e typecheck.
- [ ] **Step 5:** commit `feat(agenda): choose payer and show price when booking`.

---

### Task 8: Cobrança na gaveta do atendimento

**Files:**
- Modify: `src/app/(app)/agenda/page.tsx` (staff: `listCharges` dos itens exibidos, passado como `charges: Record<string, Charge>`), `src/components/agenda/day-view.tsx`, `week-view.tsx`, `appointment-card.tsx`, `appointment-sheet.tsx` (prop opcional `charge?: Charge`)
- Create: `src/components/billing/charge-section.tsx`, `src/components/billing/payment-form.tsx`, `src/components/billing/refund-form.tsx`, `src/components/billing/transfer-form.tsx`, `src/components/billing/situation-badge.tsx`
- Test: `src/components/billing/charge-section.test.tsx`

**Interfaces:**
- Consumes: `Charge`, ações da T6, `PAYMENT_METHOD_LABELS`.
- Produces: `ChargeSection({ charge, role, today }: { charge: Charge; role: "admin"|"reception"; today: string })` — dentro do `AppointmentSheet` só quando `isStaffRole(role) && charge`. Mostra "Forma: Particular/Convênio NOME", "Valor: R$ X" (ou "sem valor de tabela") e a situação: "Pendente (a receber)" / "Pendente" / "Pago em 12/07/2031 · Dinheiro" / "A devolver" / "Devolvido em …" / "Usado em outro atendimento". Ações por situação e papel:
  - pendente → **Registrar pagamento** (`PaymentForm`: forma obrigatória em rádio, data padrão `today`) e **Trocar forma** (se houver convênio do paciente: um botão que alterna; confirmação curta);
  - pago → **Desfazer pagamento** (só admin, com confirmação "O pagamento ficará no histórico como desfeito.");
  - a devolver → **Marcar como devolvido** (`RefundForm`, data padrão hoje) e **Usar em outro atendimento** (`TransferForm`: carrega `transferTargetsAction`, lista "dd/mm hh:mm · serviço · profissional", vazio → "Nenhum atendimento do mesmo paciente com o mesmo valor e sem pagamento.").
  - Histórico curto: desfeitos e transferências com quem e quando (nomes vêm da consulta).
- O profissional: a página nem chama `listCharges` e o componente não é montado.
- [ ] **Step 1: Teste que falha** (`charge-section.test.tsx`): renderiza cada situação com o texto acima; recepção não vê "Desfazer pagamento"; admin vê; "A devolver" mostra as duas ações; convênio mostra só "Convênio NOME" sem ações de pagamento.
- [ ] **Step 2:** rodar → FALHA.
- [ ] **Step 3:** implementar e ligar na página da agenda (busca de `listCharges` só para staff, no mesmo `await` paralelo das outras buscas staff).
- [ ] **Step 4:** teste → PASSA; `corepack pnpm test` inteiro verde.
- [ ] **Step 5:** commit `feat(agenda): show charge and payment actions in the appointment drawer`.

---

### Task 9: Tela `/financeiro`

**Files:**
- Modify: `src/app/(app)/financeiro/page.tsx` (troca o `PagePlaceholder`)
- Create: `src/components/billing/finance-tabs.tsx`, `src/components/billing/pending-list.tsx`, `src/components/billing/refund-list.tsx`, `src/components/billing/received-list.tsx`
- Test: `src/components/billing/received-list.test.tsx`, `src/components/billing/pending-list.test.tsx`

**Interfaces:**
- Consumes: `parseFinanceFilters`/`financeHref` (T1), `listPending`/`listToRefund`/`listReceived` (T6), `RefundForm`/`TransferForm` (T8), `listProfessionals` existente.
- Produces: página no layout de `src/app/(app)/lista-espera/page.tsx`: `requirePageAccess("/financeiro")`; h1 "Financeiro"; abas-link "Pendentes", "A devolver", "Recebidos" (`aria-current`); formulário GET com "De", "Até" (date) e "Profissional" (`NativeSelect`) e botão "Filtrar"; aviso `role="status"` ao atingir o limite; listas em `Card`. Pendentes: dois grupos "Atendimentos realizados sem pagamento" (com total) e "Agendados ainda não pagos". A devolver: cada linha com as ações da T8. Recebidos: resumo "Entrou R$ X · Devolvido R$ Y · Líquido R$ Z" e "por forma" (quatro linhas), depois a lista. Estados vazios: "Nenhum atendimento pendente.", "Nada a devolver.", "Nenhum pagamento no período.".
- [ ] **Step 1: Testes que falham**: `received-list` mostra os três totais formatados em BRL e os quatro por forma; `pending-list` separa os dois grupos e soma só os realizados.
- [ ] **Step 2:** rodar → FALHAM.
- [ ] **Step 3:** implementar a página e os componentes.
- [ ] **Step 4:** testes → PASSAM; lint, typecheck, `corepack pnpm test` verdes; `corepack pnpm build` limpo.
- [ ] **Step 5:** commit `feat(finance): add pending, to-refund and received lists`.

---

### Task 10: e2e, documentação e verificação final

**Files:**
- Modify: `e2e/support/db.ts` (`seedAppointment` aceita `insuranceId?: string|null`; novo `seedPayment({ appointmentId, method, paidOn, createdBy }): Promise<string>` e `paymentsState(tag)`; limpeza dos pagamentos no `deletePatients`/`deleteProfessionals` na ordem certa das FKs)
- Create: `e2e/billing.spec.ts`
- Modify: `AGENTS.md` ("Instalado (Fase 5A)" e linhas da Estrutura para `src/lib/billing/` e `src/server/billing/`), `docs/STATUS.md`, a spec (seção "Como ficou")

**Interfaces:**
- Consumes: tudo acima.
- [ ] **Step 1: e2e que falha** (`billing.spec.ts`, desktop; padrão de `patient-consents.spec.ts`: `testAs(role)`, `catalogTag()`, `seedProfessionals`, `seedPatients`, `seedCatalog`):
  - recepção: abre um atendimento particular, vê "Pendente" e o valor, registra pagamento em Dinheiro → "Pago em … · Dinheiro"; cancela o atendimento → em `/financeiro?aba=devolver` aparece; "Marcar como devolvido" → some da lista e aparece em "Recebidos" com "Devolvido".
  - recepção: transferência para outro atendimento do mesmo paciente e mesmo valor → destino "Pago"; recepção não vê "Desfazer pagamento".
  - admin: desfaz o pagamento do destino → a origem volta a "A devolver".
  - profissional (com `acquireLoginLock`): a gaveta do atendimento não mostra "Forma", "Valor" nem "Pago"; `/financeiro` redireciona para `/dashboard?acesso=negado`.
  - agendar particular num serviço sem preço particular → mensagem "Este serviço não tem valor particular cadastrado. Peça ao administrador para cadastrar."
- [ ] **Step 2:** `corepack pnpm test:e2e -- e2e/billing.spec.ts` → falha antes dos ajustes de seed; depois → PASSA.
- [ ] **Step 3:** atualizar `AGENTS.md`, `docs/STATUS.md` (5A entregue, migrações 0046–0051 só no dev, próximo passo 5B) e a spec ("Como ficou": o que mudou em relação ao plano).
- [ ] **Step 4: Verificação completa** (orquestrador, nesta ordem e sozinho no banco): `corepack pnpm lint`, `corepack pnpm typecheck`, `corepack pnpm test`, `corepack pnpm build`, `corepack pnpm test:e2e` (desktop e celular). Ler saídas e códigos de saída antes de afirmar qualquer coisa.
- [ ] **Step 5:** commit `test(e2e): cover private billing flows` e `docs: record Phase 5A in AGENTS, STATUS and spec`.

---

## Revisões
- Depois de **T3 e T4** (RLS e gatilhos): revisão independente obrigatória focada em caminho para o profissional ler valor/pagamento, para a recepção desfazer, e para dinheiro sumir (desfazer/devolver/transferir em cadeia).
- Depois de **T6**: revisão da camada de aplicação (papéis nas ações, nada de valor para o profissional, mensagens sem dado do banco).
- No fim: revisão final da branch inteira antes de propor o merge.
