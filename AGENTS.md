# AGENTS.md — López + Saúde

Sistema interno de agendamentos e gestão para a clínica familiar López + Saúde
(Fisioterapia, Odontologia, Psicologia). Requisitos completos em `docs/PRD.md` — leia antes de mudanças de escopo.

**Ao começar uma sessão, leia `docs/STATUS.md`:** ele traz o estado atual, a infraestrutura criada e o próximo passo.

## Stack
**Instalado (Fase 0):** Next.js 16 (TypeScript strict, App Router; **sem** Cache Components/PPR: todas as rotas são renderizadas por requisição, exigência da CSP com nonce) · Tailwind 4 · shadcn/ui (Base UI) · Vitest · Playwright · pnpm.
**Instalado (Fase 1A-1):** **Drizzle ORM** + driver `postgres` · **Zod** · `server-only` · banco no **Supabase** (projeto dev) com RLS aplicada.
**Instalado (Fase 1A-2):** **Supabase Auth** (`@supabase/ssr`, `@supabase/supabase-js`) com login por senha + **2FA TOTP obrigatório para todos**, `src/proxy.ts`, RBAC · `tsx` (scripts locais) e `otpauth` (só testes).
**Instalado (Fase 1A-3, concluída):** **CSP com nonce** gerada no `src/proxy.ts` (`src/lib/security/csp.ts`; `script-src` sem `unsafe-inline`; `img-src data:` só para o QR do 2FA).
**Instalado (Fase 1A-3):** limite de tentativas próprio (login e 2FA, por IP real e e-mail+IP; tabela `auth_attempts` só acessível por funções SQL) · **timeout de inatividade de 30 min** (cookie `ls_activity` gerido só pelo `src/proxy.ts`; regras em `src/lib/auth/inactivity.ts`).
**Instalado (Fase 1A-3, T4):** `connect_timeout` no pool e guarda de mesmo projeto entre Auth e banco.
**Instalado (Fase 1A-3, T5):** `verifyMfaLogin` exige exatamente um fator; testes da DAL contra o banco e e2e de ação fora do passo.
**Instalado (Fase 1A-3, T6):** revisão final independente; teste que exige proteção em toda Server Action (`src/server/auth/server-actions-guard.test.ts`).
**Instalado (Fase 1B-1):** catálogo de **serviços, convênios e valores** (`services`, `insurances`, `service_prices`; telas `/servicos` e `/convenios`). O profissional vê serviços, **nunca valores nem convênios** (RLS por linha: por isso o valor é tabela própria, não coluna).
**Instalado (Fase 1B-2a):** **profissionais** (`professionals`, `professional_services`; tela `/profissionais`): o profissional lê **só o próprio cadastro** (RLS por `profile_id = auth.uid()`); o banco garante por FK composta que o login vinculado é `professional` e que serviço e profissional são da mesma especialidade.
**Instalado (Fase 1B-2b):** **grade de horários** (`professional_work_hours`, `professional_time_off`; tela `/profissionais/[id]/horarios`): faixas semanais sem sobreposição garantida pelo banco (exclusão `btree_gist`), folgas e bloqueios em UTC digitados em Brasília (`zonedToUtc` em `src/lib/datetime.ts`); **admin e recepção** gravam (migração 0026: políticas próprias da recepção, só para profissional não removido); o profissional lê só a própria. O cadastro do profissional e o catálogo/valores continuam só do admin.
**Instalado (Fase 1B-3a):** **pacientes** (`patients` clínico-básico, `patient_private` só admin/recepção, `patient_professionals`; telas `/pacientes` e `/pacientes/[id]`): o profissional lê **só os pacientes vinculados a ele e nunca CPF, endereço, convênio, responsável nem observações** (RLS + função `app.is_own_patient`); CPF único e validado (`src/lib/patients/cpf.ts`); busca por **POST** (o termo nunca vai para a URL).
**Instalado (Fase 1B-3b):** **consentimentos LGPD** (`patient_consents`, histórico **só de inclusão**: o único privilégio de escrita é `INSERT`, sem `UPDATE`/`DELETE`/`TRUNCATE` para ninguém; só admin e recepção leem e registram; o profissional **nunca** vê consentimento nem o aviso "Sem consentimento LGPD"; `registered_by` vem de `auth.uid()` e `created_at` de `now()`, nunca do cliente; estado atual = evento mais recente por data real do consentimento) e **reativar paciente removido** (`/pacientes/removidos`, só admin, via `SUBROUTE_ACCESS` em `src/lib/auth/access.ts`).
**Instalado (Fase 2A, núcleo da agenda):** `appointments` e `appointment_prices` (migrações 0024 e 0025). **O conflito de horário é do banco:** duas exclusões (`btree_gist`) impedem sobreposição para o mesmo profissional OU o mesmo paciente (só a Cancelada libera o horário). Um **gatilho `BEFORE UPDATE`** impõe o mapa de transições de status por papel (espelhado em `src/lib/appointments/status.ts`; um teste percorre todos os pares) e a regra de horário. O profissional só lê os **próprios** atendimentos e só marca Realizada/Falta; o **valor copiado** do serviço fica em `appointment_prices`, **sem política para o profissional**; sem DELETE para ninguém (cancelar com motivo). Agendar **sempre** recusa horário fora da grade ou em folga (`checkSlot`) e cria o vínculo paciente↔profissional na mesma transação. `saveWeek` e `addTimeOff` tomam a trava **exclusiva** da agenda do profissional (`scheduleLockKey`); reservar toma a **compartilhada**.
**Instalado (Fase 2B, telas da agenda):** `/agenda` com visões de dia e de semana, filtros na URL (nenhum dado de paciente), gaveta de detalhe (status, remarcar, cancelar com motivo) e de agendar (`src/components/agenda/`). O profissional só vê os próprios atendimentos, sem Agendar, sem valor e sem o motivo do cancelamento; a tela só esconde botões (`availableActions`, do mesmo mapa de `status.ts`): a barreira é a ação, o gatilho e a RLS.
**Instalado (Fase 3A, séries e pacotes de sessões):** `appointment_series` (identidade imutável: profissional, paciente, serviço; só `SELECT`/`INSERT`, **só admin e recepção**, sem política para o profissional) e `appointments.series_id` com **FK composta** (o banco garante o mesmo profissional, paciente e serviço; migrações 0027 e 0028; o gatilho da 0025 foi reescrito só para tornar `series_id` imutável). Cada sessão é um atendimento comum: **o conflito continua das exclusões da 0025**. Criar/renovar grava **só as datas que cabem**, cada uma num **savepoint**, e lista as puladas (`nothing-fits` e nada gravado se nenhuma couber); a **prévia só lê**. Cancelar e remarcar "daqui para frente" (`shiftSeriesFrom` aplica numa ordem que evita colisão entre irmãs; o `UPDATE` exige o horário lido). `AgendaItem.series` (id e andamento) **só para a equipe**; `toItem` copia campo a campo. **Exceção conhecida:** o profissional lê o UUID `series_id` das próprias sessões na tabela (os três perfis são o mesmo papel de banco); o app nunca o repassa a ele.
**Instalado (Fase 3B-1, lista de espera: cadastro):** `waitlist_entries` (migrações 0029 a 0033; tela `/lista-espera`, **só admin e recepção**: o profissional não tem política, item de menu nem rota). Paciente + **serviço obrigatório** + profissional opcional (vazio = qualquer) + dias e faixa opcionais + nota curta. **Sem DELETE** (tirar da espera = `removed`); `UPDATE` por coluna e um **gatilho** que carimba `closed_*` e só deixa `fulfilled` apontar para um atendimento **vivo, posterior à espera, do mesmo paciente, serviço e profissional** (um atendimento atende uma espera só, por índice único); o profissional só é validado quando **muda** (manter um desativado não trava a edição). Uma espera **aberta** por paciente + serviço + profissional. O resultado das gravações é um valor (`duplicate`, `service-not-offered`...), nunca o erro do banco.
**Instalado (Fase 3B-2, sugestão da espera ao cancelar):** `cancelAppointment` devolve o horário liberado (`freed`); a ação `cancelAppointmentAction` busca os candidatos **depois** do cancelamento, em `try/catch` (**o cancelamento nunca falha por causa da espera**) e devolve só `suggestion` (profissional, início e, por candidato, id da espera, nome, serviço e fim; datas em texto, nenhum id de paciente). `findCandidates` (`src/server/waitlist/candidates.ts`, só lê): espera aberta, serviço ativo oferecido pelo profissional, preferência de dia e faixa, `classifyOccurrence` (grade, folga, passado, conflito do profissional e do paciente), ordem de chegada, **máximo 10**; a duração é a do **serviço**. `bookFromWaitlist` (`src/server/waitlist/book.ts`): **uma transação** (trava compartilhada → espera aberta e profissional compatível → contexto → início não passado → grade e folga → atendimento, valor e vínculo → espera `fulfilled` com `WHERE status='waiting'`); o pedido traz **só** espera, profissional e início (paciente, serviço e duração o servidor lê); o conflito continua das exclusões do banco. Sem migração nesta parte. A série "daqui para frente" e a remarcação **não** sugerem.
**Instalado (Fase 4A, prontuário em texto):** `clinical_notes` (UMA evolução por atendimento **Realizado**), `clinical_note_addenda` e `clinical_access_log` (migrações 0034 a 0038; seção "Prontuário" na ficha `/pacientes/[id]`, **só admin e profissional**). **O acesso é pelo AUTOR** (`professional_id` ligado ao login), **nunca pelo vínculo paciente↔profissional**: dois profissionais no mesmo paciente não leem um ao outro; o admin lê tudo e **não escreve**; a recepção **não tem política** (nem a existência da evolução). A evolução nasce como rascunho no 1º salvamento COM texto (nunca há rascunho vazio) e, ao **finalizar**, o banco a **tranca** (gatilho; nem o autor altera): correção só por **adendo** (autor e data do banco). O gatilho de INSERT dispara antes do `WITH CHECK` e devolve `42501` a quem não pode (sem revelar o que a pessoa não vê). **Log de acesso** só de inclusão (legível só pelo admin, sem coluna de texto): `recordAccess` grava na MESMA transação de cada leitura/gravação (1 `read_history` + 1 `read_note` por texto devolvido), falha fechada; `src/server/clinical/access-guard.test.ts` falha se outro arquivo tocar as tabelas clínicas ou se uma função exportada não registrar. `getPatientRecord` devolve `null` para a recepção **sem tocar no banco**. Sem anexos (4B).
**Instalado (Fase 4B-1, anexos do prontuário):** `clinical_attachments` (migrações 0039 a 0045; cartão "Anexos" na ficha `/pacientes/[id]`, **só admin e profissional**). Mesmo sigilo da evolução: o **autor** lê, anexa e remove o que é dele (**nunca pelo vínculo** com o paciente); o admin lê tudo (inclusive removidos) e não escreve; a recepção não tem política. O anexo liga ao paciente, com atendimento **Realizado** opcional. **Remover é lógico** (`removed_*`, só o autor, uma vez; o arquivo nunca é apagado do Storage). O arquivo fica no bucket **privado** `clinical-attachments` (nome = UUID, sem dado pessoal), alcançado com o **JWT do usuário** (nenhuma chave secret): a RLS de `storage.objects` decide, consultando a tabela. **Pelo nosso servidor** (nenhum link do Storage chega ao navegador; a CSP não mudou): envio por Server Action (`bodySizeLimit` 5 MB, **global às ações**), abertura por Route Handler `GET /pacientes/[id]/anexos/[attachmentId]` (`nosniff`, `no-store`; PDF baixa, imagem abre). Tipo pelos **primeiros bytes** (PDF, JPEG, PNG, WebP; nunca SVG/HTML), até **4 MiB**, conferido na ação, no banco (CHECK) e no bucket; foto grande é reduzida no navegador. O mesmo arquivo não entra duas vezes (índice único por paciente + autor + hash, enquanto não removido). O nome do arquivo é texto sensível (só na ficha de quem lê). Log único `clinical_access_log` com `upload_attachment`/`read_attachment`/`remove_attachment`: **a abertura grava o acesso ANTES de entregar o arquivo** (falha fechada); `src/server/storage/storage-guard.test.ts` falha se algo fora de `src/server/clinical` importar o Storage. **Teste de gatilho "sozinho": use tabela TEMPORÁRIA com os mesmos gatilhos, nunca `alter table ... disable row level security` nem `create policy` na tabela real** (pedem ACCESS EXCLUSIVE e travam as outras suítes: SQLSTATE 55P03). A prova do consentimento é a 4B-2.
**Instalado (Fase 5A, cobrança dos particulares):** `appointment_payments` (migrações 0046 a 0053; tela `/financeiro` com Pendentes, A devolver e Recebidos, **só admin e recepção**) e `appointment_prices` agora **sempre** grava o pagador (`insurance_id` nulo = particular; convênio sem valor de tabela tem `price_cents` nulo, o particular exige valor por CHECK) e aceita `UPDATE` controlado por coluna e gatilho (troca de forma, só sem pagamento valendo e com o atendimento nem cancelado nem faltado). **Particular sem valor cadastrado recusa o agendamento** ("Este serviço não tem valor particular cadastrado. Peça ao administrador para cadastrar."). **Pagamento valendo** = nem desfeito (`undone_*`), nem devolvido (`refunded_*`), nem levado adiante por uma transferência viva (`transferred_from` de um destino não desfeito): **um por atendimento, garantido pelo gatilho de INSERT** sob `pg_advisory_xact_lock(hashtextextended('appointment-payment:'||id,0))`, tomado **antes** de ler status e valor (0052); a mesma trava serializa a troca de forma (0051) e o desfazer (0050); sem índice único (a origem de uma transferência continua aberta no atendimento antigo). **Sem DELETE para ninguém**; carimbos (`created_by`, `undone_by`, `refunded_by`) e o **valor** vêm do banco, nunca do cliente. A situação ("Pendente", "Pago", "A devolver", "Devolvido", "Usado em outro atendimento") é **calculada** do status do atendimento e dos pagamentos, nunca gravada. Recepção e admin registram, devolvem e transferem (mesmo paciente, particular, mesmo valor, sem pagamento valendo); **só o admin desfaz**, e desfazer o destino de uma transferência reabre a origem como "A devolver" (recusado, `replaced`, se a origem já tem outro pagamento valendo OU deixou de ser particular ou de ter o valor do pagamento: 0053). **O profissional não tem política nenhuma**: nem valor, nem pagamento, nem a existência de cobrança (nada serializado ao cliente; `listCharges` devolve `{}` para ele sem consultar). Recebidos é regime de caixa (entrou, devolvido, líquido, por forma; a transferência conta uma vez só). Race pagar × cancelar termina como pagamento em atendimento cancelado = "A devolver" (visível, nunca perdido: o `FOR SHARE` foi retirado, ver a spec). O erro 40P01 vira "ocupado". **Recusas da 0053:** devolução datada antes do pagamento (`refund-before-payment`, 23514), troca de forma para o pagador que o atendimento já tem (23514, o app devolve `changed`) e desfazer destino cuja origem mudou de forma ou valor (23505); o admin também desfaz um pagamento "A devolver". Código: `src/lib/billing/` (puros: situação, totais, filtros, textos, schemas), `src/server/billing/` (`withUser`; `actions.ts` todas `requireRole("admin","reception")`, `undoPaymentAction` só `admin`) e `src/components/billing/`.
**Planejado:** deploy na **Vercel**.

> O Next.js desta versão tem mudanças de API: antes de escrever código de framework, consulte `node_modules/next/dist/docs/` (veja o bloco ao final deste arquivo). Se um comando abaixo ainda não existir, crie-o em vez de inventar alternativa e mantenha esta seção atualizada.

## Comandos
```bash
pnpm install                 # instala dependências
pnpm dev                     # app em http://localhost:3000
pnpm build && pnpm start     # build e execução de produção local

pnpm lint                    # ESLint
pnpm typecheck               # next typegen && tsc --noEmit
pnpm test                    # unitários/componentes (Vitest, jsdom)
pnpm test:e2e                # fluxos completos (Playwright: desktop e mobile; sobe o `pnpm dev`). Usa o Supabase DEV com usuários fictícios (criados e apagados pelo projeto `setup`/`cleanup`); SEM `.env.local` completo é pulado

pnpm db:generate             # gera migração a partir do schema (use --custom para SQL à mão: RLS, grants, funções)
pnpm db:migrate              # aplica migrações via DIRECT_URL; RECUSA se o projeto não for o de MIGRATION_PROJECT_REF
pnpm users:link <e-mail> <admin|reception|professional> "<Nome>"   # vincula o papel a um usuário criado no painel do Supabase (dono do banco)
pnpm users:reset-mfa <e-mail> [--yes]   # recuperação de 2FA (celular perdido): remove fatores e sessões; sem --yes só simula

# Ainda NÃO existem:
pnpm db:seed                 # dados FICTÍCIOS, somente no ambiente de DEV (previsto na 1B, com os cadastros)
pnpm backup                  # exporta banco + anexos criptografados (ver PRD, seção 5)
```
**Antes de dizer que terminou:** `pnpm lint && pnpm typecheck && pnpm test` devem passar. Mudanças de fluxo/UI: rode também `pnpm test:e2e` e confira no navegador (desktop e celular).

**Testes de integração do banco** (`src/server/db/*.test.ts`, inclusive `session-dal.test.ts`, que commita fixtures fictícios e os apaga no fim) rodam contra o Supabase **dev** usando o `.env.local`, em transações sempre revertidas e só com dados fictícios. Sem `.env.local` eles são **pulados** (a suíte continua verde). Eles recusam rodar fora do projeto de `MIGRATION_PROJECT_REF`. **Testes de RLS:** use `harness.shared(seed)` de `src/server/db/rls-harness.ts` (cenário montado UMA vez por arquivo, cada teste num savepoint sempre desfeito; `rls-harness.test.ts` guarda o isolamento) em vez de `inTx`, que refaz usuários e fixtures a cada teste (cada ida ao banco remoto custa ~150 ms). Arquivo de RLS grande: divida em dois (ex.: `patients-rls.test.ts` e `patients-rls-write.test.ts`, com o cenário em `patients-rls-fixture.ts`) para rodarem em paralelo.

**Variáveis (`.env.local`, modelo em `.env.example`):** `NEXT_PUBLIC_SUPABASE_URL` e `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (públicas), `DATABASE_URL` (Transaction pooler, porta 6543, usuário `app_backend.<ref>`), `DIRECT_URL` (Session pooler, porta 5432, usuário `postgres.<ref>`; a conexão direta do plano Free é só IPv6) e `MIGRATION_PROJECT_REF`. A senha de `app_backend` é gerada fora do Git, **nunca** vai em migração, chat ou commit. Na Vercel configure **somente** as duas variáveis públicas e `DATABASE_URL`: `DIRECT_URL` (dono `postgres`) e `MIGRATION_PROJECT_REF` não vão para o app. O app recusa iniciar se `DATABASE_URL` não usar o papel `app_backend` ou se o projeto dela (`app_backend.<ref>`) for diferente do de `NEXT_PUBLIC_SUPABASE_URL`. Tabela variável × ambiente e checklist de produção: `docs/STATUS.md`.

## Estrutura (alvo)
```
src/app/            rotas e telas (App Router); (app)/ = telas com o shell da clínica
src/components/     layout/ (shell, menu), ui/ (shadcn), componentes reutilizáveis
src/lib/            utilitários puros: money (BRL em centavos), datetime (Brasília), navigation (menu)
src/test/           setup do Vitest
e2e/                testes Playwright (*.spec.ts)
docs/               PRD, specs/ e plans/; docs/brand/ identidade visual

src/server/         código só de servidor (`import "server-only"`): env.ts (variáveis validadas com Zod)
src/server/db/      schema.ts, migrations/ (SQL versionado), client.ts (cliente cru, PRIVADO),
                    with-user.ts (`withUser`: único acesso a dados), migration-guard.ts, admin-users.ts, testes de RLS
src/server/auth/    session.ts (DAL: requireUser/requireRole/requirePageAccess), actions.ts (Server Actions
                    de login/2FA/logout), mfa-step.ts, step-gate.tsx
src/lib/catalog/    schemas.ts (Zod de serviços/convênios/valores), labels.ts (especialidades pt-BR) (puros, testados)
src/server/catalog/ queries.ts e mutations.ts (só `withUser`), actions.ts (Server Actions, todas `requireRole("admin")`)
src/lib/professionals/ schemas.ts (Zod), labels.ts (conselho derivado da especialidade) · src/lib/phone.ts (telefone BR: só dígitos) (puros, testados)
src/server/professionals/ queries.ts e mutations.ts (só `withUser`; gravação atômica do cadastro + serviços), actions.ts (todas `requireRole("admin")`)
src/lib/appointments/ status.ts (mapa de transições por papel), labels.ts, schemas.ts (Zod de agendar/remarcar/cancelar/status e filtros da URL: puros, testados) · src/server/appointments/ queries.ts, mutations.ts (só `withUser`; uma transação por pedido: trava, regras, valor e vínculo), actions.ts (admin e recepção agendam/remarcam/cancelam; o profissional só muda status)
src/lib/waitlist/ match.ts (`matchesPreference`, `describePreference`), schemas.ts (inclui `bookFromWaitlistSchema`), filters.ts (puros, testados) · src/server/waitlist/ queries.ts, mutations.ts (só `withUser`), candidates.ts (`findCandidates`), book.ts (`bookFromWaitlist`), actions.ts (todas `requireRole("admin", "reception")`), messages.ts
src/lib/attachments/ files.ts (tipo pelos bytes, limite de 4 MiB, nome de exibição), schemas.ts, download.ts (cabeçalhos da entrega), format.ts, resize.ts (só navegador) · src/server/storage/ types.ts (`AttachmentStore`), supabase-store.ts, memory-store.ts (falso dos testes), index.ts (`getAttachmentStore`: só `src/server/clinical` importa) · src/server/clinical/ attachments.ts (`uploadAttachment`, `openAttachment`, `removeAttachment`), attachment-actions.ts, attachment-open.ts, author.ts · src/lib/clinical/ schemas.ts (Zod da evolução, do adendo e de finalizar: texto limpo, 1 a 20 000 caracteres por pontos de código, sem controle; puros, testados) · src/server/clinical/ access-log.ts (`recordAccess`), queries.ts (`getPatientRecord`, só `withUser`), mutations.ts (`saveNote`, `finalizeNote`, `addAddendum`: valores, nunca erro do banco), actions.ts (todas `requireRole("professional")`), messages.ts · src/components/clinical/ (seção "Prontuário", gaveta de texto, finalizar com confirmação)
src/lib/appointments/series.ts (datas da série, `classifyOccurrence`, `shiftSeriesFrom`, andamento), series-format.ts (textos da prévia e do andamento: puros, testados) · src/server/appointments/series-mutations.ts (só `withUser`; prévia, criar, renovar, cancelar e remarcar daqui para frente), series-actions.ts (todas `requireRole("admin", "reception")`), messages.ts (mensagens fixas compartilhadas)
src/lib/schedule/  time.ts, week.ts, schemas.ts, format.ts, availability.ts (`checkSlot`), calendar.ts (semana de segunda a domingo, janelas em UTC) (grade, folgas e disponibilidade: puros, testados) · src/server/schedule/ queries.ts, mutations.ts (trava por profissional ao gravar a semana), actions.ts (todas `requireRole("admin")`)
src/lib/patients/  cpf.ts, age.ts, labels.ts, schemas.ts (CPF, idade/maioridade, Zod do cadastro: puros, testados), consents.ts (Zod do consentimento, `currentConsents`, regra do aviso: pura, testada) · src/server/patients/ queries.ts, mutations.ts (só `withUser`; gravação atômica; erro inesperado sem consulta/parâmetros no log; `restorePatient`), actions.ts (admin e recepção; remover e reativar só admin; `searchPatients` por POST), consent-queries.ts, consent-mutations.ts, consent-actions.ts (admin e recepção; a nota é texto livre: nunca em log nem em erro)
src/lib/billing/ situation.ts (situação da cobrança, `livePayment`, totais de Recebidos), methods.ts (formas de pagamento e rótulos), filters.ts (`parseFinanceFilters`, `financeHref`), charge-text.ts (textos da gaveta), schemas.ts (Zod de pagamento, devolução, transferência, troca de forma: puros, testados) · src/server/billing/ queries.ts (`listCharges`, `getPayerOptions`), finance-queries.ts (listas do Financeiro, tetos de 500), mutations.ts (só `withUser`; registrar, desfazer, devolver, transferir, trocar forma: valores como `denied`/`busy`/`no-price`, nunca o erro do banco), shared.ts, messages.ts, actions.ts (`requireRole("admin","reception")`; desfazer só `admin`) · src/components/billing/ (seção "Cobrança" da gaveta, formulários, listas do `/financeiro`)
src/lib/auth/       access.ts (matriz de acesso por tela), route-guard.ts, steps.ts, schemas.ts, qr.ts (puros, testados)
src/lib/supabase/   env.ts (variáveis públicas), server.ts (cliente por requisição), proxy.ts (renovação de sessão)
src/proxy.ts        checagem OTIMISTA de sessão em todas as rotas (só JWT, sem banco)
scripts/            comandos locais do dono do banco (users:link, users:reset-mfa)
drizzle.config.ts   config do drizzle-kit (usa DIRECT_URL e a trava de projeto)

```

## Convenções
- **Idioma:** UI, mensagens e textos em **pt-BR**; código, identificadores e commits em **inglês**.
- **TypeScript strict**; sem `any` (use `unknown` + validação). Validação de entrada com **Zod** em toda fronteira (forms, actions, API).
- **Autorização no servidor** (camada única de acesso a dados em `src/server`) **e** reforçada por **RLS** no Supabase, com as políticas versionadas em migrações SQL. Perfis: `admin`, `reception`, `professional`. Recepção nunca lê prontuário; profissional só os próprios pacientes; admin acessa tudo. Todo acesso a prontuário gera log de auditoria.
- **Auth:** Supabase Auth, login por senha + **2FA TOTP obrigatório para TODOS os perfis**; sem cadastro público (desligado no painel). Usuários são criados no **painel do Supabase** e o papel vinculado com `pnpm users:link` (nenhuma chave *secret* no app). Só o `src/proxy.ts` renova o token **e aplica o timeout de inatividade (30 min)**; Server Components/Actions apenas leem a sessão (`getClaims`, nunca `getSession` no servidor). Sem "esqueci minha senha" por e-mail por ora (reset pelo painel).
- **Proteção de telas e ações:** o `proxy` é só uma checagem otimista. **Toda** página do grupo `(app)`, Server Action e Route Handler não público chama `requirePageAccess(rota)`/`requireUser()`/`requireRole(...)` (`@/server/auth/session`); o layout NÃO basta (não re-renderiza a cada navegação). O `proxy` deixa passar o POST de Server Action (o cliente do Next não segue o 307): a proteção é de cada ação, e `src/server/auth/server-actions-guard.test.ts` falha se uma ação exportada de arquivo `"use server"` não chamar `requireUser`/`requireRole`/`requirePageAccess`/`requireStep` (ou não estiver na lista de públicas de propósito). Tela nova: registre-a em `src/lib/auth/access.ts` (rota desconhecida é negada) e teste por papel. Ler sessão (cookies) dentro de `<Suspense>` (boa prática de streaming; o build não exige mais). **Não ligar `cacheComponents`/`partialPrefetching`** e manter `await connection()` no layout raiz: um shell estático não recebe o nonce da CSP e o React deixa de hidratar (medido; guardado por `src/lib/security/dynamic-rendering.test.ts`). Dado de paciente/agenda nunca em cache compartilhado.
- **Datas:** salvar em UTC; exibir em `America/Sao_Paulo`. **Dinheiro:** inteiro em centavos, formatar em BRL só na exibição.
- **Banco:** toda alteração via migração versionada; nunca editar migração já aplicada. Exclusão de dados clínicos é lógica (soft delete) com auditoria.
- **Acesso a dados (RLS de verdade):** o app conecta como `app_backend` (sem BYPASSRLS, sem privilégios próprios) e **todo** acesso passa por `withUser({ userId }, async (tx) => …)` de `@/server/db/with-user`, que assume o papel `authenticated` com o usuário logado. **Nunca** importe `@/server/db/client` fora de `src/server/db/` (regra ESLint). Toda tabela nova: `.enableRLS()` no schema, `REVOKE` de `anon`/`PUBLIC`, `GRANT` mínimo a `authenticated`, políticas em migração SQL **e uma política `RESTRICTIVE` exigindo `aal2`** (modelo: migração `0003_require_aal2.sql`; a URL e a chave publishable são públicas e a Data API aceita um JWT só de senha, então a RLS também exige o 2FA; o teste de catálogo falha se faltar), **com teste de RLS por perfil** (modelo: `rls.test.ts`). O papel do usuário vem de `app.current_app_role()` (lê `profiles`), não do JWT.
- **Agenda:** conflito de horário (profissional e paciente) é checado no servidor e protegido por constraint/transação no banco, não só na UI.
- **Portabilidade (PRD 6.1):** configuração só por variáveis de ambiente (`.env`, mantenha `.env.example` atualizado); anexos pela interface de storage; jobs como rotas HTTP protegidas por segredo (Vercel Cron); evite recursos exclusivos da Vercel quando houver alternativa padrão.
- **Ambientes:** produção (dados reais) e dev/preview (projeto Supabase separado). Dados reais só em produção.
- **UI:** mobile-first e acessível (WCAG AA). Cores e fontes só via tokens do tema (marca: amarelo `#F7CB2C`, medido na logo, + preto `#111111`; texto preto sobre amarelo; token `--brand` em `src/app/globals.css`). Cores de status separadas da cor de marca.
- **Testes:** obrigatórios para regras de conflito de agenda, recorrência, permissões (RBAC) e cálculo financeiro. Teste novo ao corrigir bug.
- **Commits:** Conventional Commits (`feat:`, `fix:`, `chore:`…), pequenos e focados.
- Prefira código simples e dependências já presentes; justifique qualquer biblioteca nova.

## Skills
Skills de terceiros copiadas para `.claude/skills/`, **sem rodar instaladores** (`npx` ou plugin) e versionadas aqui: atualizar é baixar de novo e **ler o diff** antes de integrar. **Elas ficam abaixo deste arquivo:** em conflito, valem as Convenções e as Proibições, `docs/brand/` e os tokens do tema.

### antislop
Regras contra "cara de IA" em UI e código, de [miqdadbadjuber/anti-slop](https://github.com/miqdadbadjuber/anti-slop) (MIT, v3.2.33). Nunca `npx antislop-ai --update` às cegas.

| Skill | Use quando |
|---|---|
| `antislop` | Núcleo: carregue junto com qualquer uma das outras. |
| `antislop-ui` | Criar ou alterar tela, componente, cor, espaçamento ou movimento. |
| `antislop-human` | Acessibilidade: contraste, teclado, foco, estados (WCAG AA). |
| `antislop-layoutmobile` | Layout responsivo: quebra de grade, overflow, alvos de toque de 44px, menu no celular. |
| `antislop-code` | Revisar comentários de código (só comentários: nunca altera o código). |

- **Marca e stack não mudam:** a skill não troca a marca (amarelo `#F7CB2C` + preto `#111111`) nem a stack (shadcn/ui).
- **Sem telemetria:** ignore a recomendação de coletar Web Vitals em produção em `antislop-ui/references/CORE-WEB-VITALS.md`; a proibição de analytics das Proibições prevalece.
- **Contraste:** `antislop-human` traz `contrast-check.py` (precisa de Python 3; no Windows, `python`). Exemplo: `python .claude/skills/antislop-human/contrast-check.py "#111111" "#F7CB2C"` (12,17:1, passa); amarelo sobre branco dá 1,55:1 e reprova. Rode o `--selftest` após atualizar a skill.
- **Modo do núcleo (`during`/`after`):** o núcleo pergunta o modo na primeira ativação de cada sessão, até haver preferência salva em `%APPDATA%\antislop\settings.json` (campo `mode`; é preferência pessoal, fora do repositório).
- **Comentários e textos em pt-BR:** os exemplos das skills são em inglês; aplique o princípio (comentário explica o porquê, sem banners nem narração de passos), não a frase literal.

### Vercel (React)
De [vercel-labs/agent-skills](https://github.com/vercel-labs/agent-skills) (o repositório não traz arquivo de licença; só o frontmatter diz `license: MIT`). Copiados só `SKILL.md` e `rules/` (sem o `AGENTS.md` compilado, que repete as regras e se confundiria com este arquivo).

| Skill | Use quando |
|---|---|
| `react-best-practices` | Escrever ou revisar componente, página ou busca de dados: cascatas assíncronas, bundle, Suspense, o que vai ao cliente, re-render. |
| `composition-patterns` | Componente com muitas props booleanas, componente composto, estado compartilhado entre irmãos (ex.: gavetas da agenda). |

**Regras que NÃO valem aqui** (conflitam com as Convenções e Proibições):
- `server-cache-lru` e `js-cache-function-results`: cache em memória entre requisições. Dado de paciente/agenda nunca em cache compartilhado, e isso contornaria a RLS por usuário. O `React.cache()` (por requisição, como em `session.ts`) é permitido.
- `client-swr-dedup` e `async-dependencies`: pedem SWR e `better-all`; o projeto usa Server Actions e RSC, e biblioteca nova exige justificativa.
- `bundle-defer-third-party`: trata de analytics; telemetria é proibida.
- `server-after-nonblocking`: `after()` **nunca** para log de acesso ao prontuário ou auditoria (precisam ser garantidos, na mesma transação).
- `rendering-hydration-no-flicker`, `rendering-script-defer-async`, `rendering-resource-hints`: script inline exige o nonce da CSP (`script-src` sem `unsafe-inline`) e domínio externo exige a CSP e aprovação.
- `client-localstorage-schema`: nunca PII nem dado de saúde no navegador.
- `js-*` e `advanced-*` (microotimizações): só com problema medido.
- **APIs do Next:** as regras de Next (`after()`, `next/dynamic`, `next/script`...) foram escritas fora desta versão (16.4.5). Antes de aplicar uma, confira `node_modules/next/dist/docs/` (bloco ao final deste arquivo).

## Fluxo de trabalho
Adaptado do workflow do projeto [Superpowers](https://github.com/obra/superpowers) (só a metodologia; o plugin não é dependência).

**Classifique antes de agir:**
- **Pequena** (bug localizado, texto/estilo, teste): faça direto, seguindo os passos 5 a 7.
- **Grande:** nova fase/módulo do PRD, schema ou migração, auth/RBAC/RLS, prontuário e anexos, WhatsApp, backup/infra, refactor em muitos arquivos, qualquer decisão que mude o PRD. Use **plan mode** e siga todos os passos, só implementando após aprovação.

**Passos (mudança grande):**
1. **Entender e questionar (brainstorming).** Antes de qualquer código, leia o que já existe (PRD, código, docs) e não pergunte o que já está respondido. Devolva com suas palavras o que entendeu e o porquê. Faça **uma pergunta por vez**, a de maior impacto. Se algo não for óbvio, apresente 2–3 abordagens com prós e contras e uma recomendação, e espere a escolha.
2. **Design aprovado.** Registre a decisão em `docs/specs/AAAA-MM-DD-<tema>.md` (curto se for pequeno) e obtenha aprovação antes de planejar. Se mudar o PRD, atualize `docs/PRD.md` na mesma entrega.
3. **Ambiente isolado.** Trabalhe numa branch própria (git worktree, se possível). Rode a suíte antes de começar para ter uma base verde.
4. **Plano em tarefas pequenas.** Salve em `docs/plans/AAAA-MM-DD-<tema>.md`. Cada tarefa: 2–5 minutos, caminhos exatos de arquivos, interfaces/assinaturas, o teste que a prova e o comando de verificação. Princípios: **YAGNI** e **DRY**. Plano com vários subsistemas independentes vira vários planos.
5. **Executar tarefa a tarefa com TDD.** Ciclo **RED → GREEN → REFACTOR**: escreva o teste, **veja-o falhar pelo motivo certo**, escreva o mínimo para passar, veja passar, refatore. *Sem código de produção sem um teste falhando antes*; se escreveu código antes do teste, descarte e refaça. Exceções (confirme com o usuário): protótipo descartável, código gerado, configuração e ajuste puramente visual.
6. **Revisão a cada tarefa.** Peça revisão a um subagente com contexto enxuto (descrição, requisitos, diff), não com todo o histórico da sessão. Corrija o que for **crítico** e **importante** antes de seguir; registre os menores. Se o revisor estiver errado, responda com argumento técnico e teste. Tarefa grande ou sensível (RBAC, financeiro, migração): revisão obrigatória; revisão final da branch antes de integrar.
7. **Verificação antes de afirmar sucesso.** *Nenhuma afirmação de conclusão sem evidência recente.* Rode os comandos completos nesta mesma resposta (`pnpm lint`, `typecheck`, `test`, e `test:e2e` se mexeu em fluxo/UI), leia a saída e o código de saída, e só então declare. Proibido "deve funcionar", "provavelmente" ou comemorar antes de verificar. Se delegou a um subagente, confira você mesmo o diff.
8. **Finalizar a branch.** Com a suíte verde, apresente as opções ao usuário: (1) integrar localmente na branch base, (2) abrir Pull Request, (3) manter a branch. Confirme a branch base antes de mesclar. Descartar trabalho só se o usuário pedir explicitamente.

**Depurando:** investigue a **causa raiz** antes de corrigir (reproduza, leia o erro completo, rastreie a origem, compare com código que funciona, teste uma hipótese por vez). Nada de "chutar" correções; todo bug corrigido ganha um teste de regressão que falhou antes da correção.

**Regras gerais**
- Commit/push somente quando o usuário pedir. Ao aprovar um plano, o usuário pode autorizar commits por tarefa (Conventional Commits).
- Nunca confie cegamente em relatório de subagente; verifique no diff e rodando os comandos.
- Não misture mudanças não relacionadas na mesma entrega.
- **`docs/STATUS.md` é responsabilidade do assistente, sem precisar de pedido.** Ao concluir cada etapa (parte entregue, tarefa grande, merge confirmado pelo usuário, decisão do dono, pendência resolvida ou nova), atualize o STATUS na mesma resposta: o estado, o próximo passo e as pendências. Mantenha-o **curto**: quando uma etapa fecha, troque o detalhe dela por uma linha com ponteiro para a spec/plano (o histórico fica no git) e **não apague** decisão, pendência, armadilha ou regra que ainda vale. Corrija o que ficou velho (branch que não existe mais, contagem de migrações). A edição entra no próximo commit; o commit continua só quando o usuário pedir.

## Proibições
- **Nunca** usar dados reais de pacientes em código, testes, seeds, fixtures, prints ou logs. Só dados fictícios.
- **Nunca** commitar segredos (`.env`, tokens do WhatsApp/Meta, chaves de backup) nem logar dados de saúde ou PII (CPF, telefone, prontuário).
- **Nunca** contornar ou duplicar a checagem de permissões, nem criar rota/endpoint sem autorização.
- **Nunca** criar rota pública, desativar RLS, usar a chave `service_role`/*secret* do Supabase no cliente/browser ou prefixar segredos com `NEXT_PUBLIC_`. As **únicas** variáveis `NEXT_PUBLIC_` permitidas são `NEXT_PUBLIC_SUPABASE_URL` e `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (públicas por natureza; ver `src/lib/supabase/env.ts`).
- **Nunca** apontar `pnpm dev`, testes, seeds ou migrações experimentais para o banco de **produção**.
- **Nunca** rodar comandos destrutivos (`drop`, `truncate`, `rm -rf`, reset de banco) sem confirmação explícita do usuário e backup prévio.
- **Nunca** editar migrações já aplicadas, nem apagar registros clínicos de forma física.
- **Nunca** fixar URLs/caminhos/regiões no código nem criar dependência de recursos exclusivos da Vercel sem necessidade.
- **Nunca** deixar o site ser indexado por buscadores (manter `noindex`).
- **Nunca** usar texto amarelo sobre fundo branco (contraste insuficiente).
- **Nunca** adicionar telemetria/analytics ou enviar dados a serviços externos sem aprovação.
- Não implementar itens fora do escopo do MVP (autoagendamento, TISS/nota fiscal, teleconsulta, app nativo, odontograma) sem alteração prévia do PRD.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
