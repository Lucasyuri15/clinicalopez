# Fase 5A — Cobrança de atendimentos particulares (spec)

**Status:** **aprovada pelo dono em 2026-11-28**; passou por uma leitura independente de "construtor" (as dúvidas dela estão resolvidas no texto). **Plano:** ainda não escrito. A Fase 5 do PRD ("Financeiro e Dashboard") é entregue em duas partes: **5A (esta: cobrança)** e **5B (dashboard e indicadores, spec própria depois)**, porque os indicadores financeiros dependem dos dados da 5A.

## Por que
Hoje o sistema copia o valor do serviço ao agendar, mas ninguém vê esse valor e não há registro de pagamento: a recepção não sabe quem já pagou, quem deve, nem o que precisa ser devolvido. Pacientes pagam também em dinheiro em espécie. O objetivo é a recepção registrar o pagamento dos atendimentos **particulares** e ninguém esquecer dinheiro pendente ou a devolver. Convênio é cobrado fora do sistema: aqui só fica registrado que o atendimento foi por convênio, e qual.

## Decisões do dono (2026-11-28)
| Tema | Decisão |
|---|---|
| Valores | Definidos pelo **admin** em conversa com cada profissional, na tabela de preços do catálogo (já é só do admin desde a 1B-1). **O preço é por serviço (e por convênio), não por profissional**: o catálogo não muda; se um profissional precisar cobrar diferente, o admin cria um serviço com nome próprio. **Não há edição de valor por atendimento**, nem pela recepção nem pelo admin. |
| Convênio | Só **registrar** que o atendimento foi por convênio e qual. Sem controle de valor a receber nem de pagamento do convênio ("não nos cabe"). |
| Particular | Ao agendar nasce uma cobrança **pendente**; vira **paga** quando o paciente paga (inclusive em dinheiro). |
| Cancelou ou faltou | A cobrança **some** (deixa de ser pendente e de contar como a receber). |
| Pagou e depois cancelou ou faltou | A recepção fala com o paciente (WhatsApp) e oferece remarcar; se não quiser, a devolução é **manual, fora do sistema**. No sistema o pagamento vai para **"A devolver"** e termina como **"Devolvido"** ou **"Usado em outro atendimento"** (a nova consulta do mesmo paciente já nasce paga). |
| Como guardar | **Tabela de pagamentos** (abordagem 2, abaixo). |
| Ordem | 5A antes da 5B. |

## Abordagens consideradas
1. **Campos no valor do atendimento** (`appointment_prices` ganha "pago em", "forma", "devolvido em"…): sem tabela nova, mas "usar em outro atendimento" vira copiar e limpar campos entre atendimentos, e o histórico (quem desfez, de onde veio) se perde.
2. **Tabela de pagamentos (escolhida):** uma linha por pagamento ligada ao atendimento; desfazer, devolver e transferir são carimbos na linha, com quem e quando, e o banco impede mudança fora das regras (padrão da 4B-1). "Pendente" e "A devolver" são **calculados** a partir do status do atendimento e do pagamento: nada a sincronizar quando o status muda.
3. **Livro-caixa só de inclusão** (cada fato é uma linha imutável; estado = soma dos fatos; padrão dos consentimentos): auditoria máxima, mas toda tela e todo total recalculam o estado; custo alto para uma clínica de 3 profissionais.

## Comportamento
**Forma de atendimento (pagador).**
- Ao agendar, a equipe escolhe **Particular** ou o **convênio do cadastro do paciente** (só aparece se o paciente tiver convênio ativo). Vem preenchido com o convênio do cadastro, se houver; senão, Particular.
- **Particular exige valor particular cadastrado** para o serviço. Sem ele o agendamento é **recusado** com a mensagem "Este serviço não tem valor particular cadastrado. Peça ao administrador para cadastrar." (hoje o sistema agenda e fica sem valor).
- **Convênio** grava o convênio e o valor de tabela do convênio **se existir**; sem valor de convênio o agendamento **segue** (o valor só serve aos indicadores da 5B).
- O valor é o do **catálogo no momento do agendamento**; mudanças posteriores de preço não alteram atendimentos já marcados.
- **Forma padrão do paciente:** o convênio do cadastro se estiver ativo e não removido; senão, Particular (a mesma regra que `resolvePrice` usa hoje).
- **Séries:** a forma é escolhida uma vez ao criar a série e vale para as sessões criadas. **Renovar** usa a forma da sessão mais recente não cancelada da série (sem coluna nova em `appointment_series`, que é imutável); se aquele convênio não estiver mais ativo, usa a forma padrão do paciente. **Agendar da lista de espera:** usa a forma padrão do paciente (sem seletor no "um clique"); se for Particular sem valor cadastrado, o agendamento **falha com a mesma mensagem** (os candidatos não são filtrados por preço: o admin cadastra todos os valores); corrige-se a forma depois pela troca.
- **Trocar a forma** (Particular ↔ convênio) num atendimento já marcado: admin e recepção, **só enquanto não houver pagamento válido** e o atendimento **não estiver cancelado nem com falta**; o valor é recalculado do catálogo vigente, com as mesmas regras acima.

**Situação da cobrança** (só particular; calculada, nunca gravada):
| Atendimento | Sem pagamento válido | Com pagamento válido |
|---|---|---|
| Agendado / Confirmado | Pendente (futuro) | Pago (adiantado) |
| Realizado | **Pendente (a receber)** | Pago |
| Cancelado / Falta | — (some) | **A devolver** |

**Pagamento.**
- **Registrar pagamento:** recepção e admin. Campos: **forma** (Dinheiro, PIX, Cartão de débito, Cartão de crédito) e **data do recebimento** (padrão hoje, em Brasília; não pode ser futura; pode ser anterior ao atendimento). Valor = **valor integral do atendimento**, copiado para o pagamento no registro. Sem pagamento parcial nem parcelas (parcelar no cartão é da maquininha).
- **No máximo um pagamento válido por atendimento.** Pode ser registrado a qualquer momento (adiantado inclusive) enquanto o atendimento não estiver cancelado nem com falta.
- **Remarcar** mantém o pagamento (é o mesmo atendimento).
- **Desfazer** (pagamento registrado por engano: o dinheiro **não** entrou, ou entrou em outro atendimento ou forma): **só o admin**, a partir de um pagamento válido (inclusive "A devolver"). O pagamento fica no histórico como desfeito, com quem e quando; o atendimento volta a "Pendente" (ou a nada, se cancelado ou com falta). **Desfazer um pagamento criado por transferência desfaz a transferência:** na mesma transação o pagamento de origem volta a ser válido (portanto "A devolver"), e o dinheiro nunca some.
- **Devolvido:** recepção e admin, só para pagamento **A devolver**; registra a data da devolução.
- **Usar em outro atendimento:** recepção e admin, só para pagamento **A devolver**. O destino é um atendimento **do mesmo paciente**, **particular**, **não cancelado nem com falta**, **sem pagamento válido** e com **o mesmo valor** do pagamento. Numa única transação o pagamento original fica "transferido" e nasce um pagamento válido no destino, ligado ao original (mesma forma e data de recebimento). Se o valor for diferente: devolver e registrar um pagamento novo.
- Se o admin corrigir Falta → Realizada de um atendimento cujo pagamento está "A devolver", ele volta a "Pago" sozinho (é calculado). Se o pagamento já tiver sido devolvido ou transferido, o atendimento fica Pendente.

## Dados (migrações a partir da 0046, só no Supabase dev)
- **Pagador sempre registrado:** todo atendimento novo grava a forma em `appointment_prices` (`insurance_id` nulo = particular). Para o convênio sem valor, `price_cents` passa a aceitar nulo **só quando há convênio** (CHECK: particular exige valor). Trocar a forma exige `UPDATE` controlado nessa tabela (hoje só tem `SELECT, INSERT`): grant por coluna + gatilho com as regras acima. **Nunca editar a migração 0024/0025**: nova migração.
- **`appointment_payments`** (nome final do construtor): `id`, `appointment_id`, `amount_cents` (CHECK como o de preços), `method` (CHECK na lista), `paid_on` (date), `created_by` (default `auth.uid()`), `created_at` (`now()`), carimbos de fim exclusivos entre si (`undone_at/by`, `refunded_on` + `refunded_at/by`, `transferred_at/by` + vínculo ao pagamento criado no destino), e no pagamento criado por transferência, o vínculo ao de origem. **Índice único parcial:** um pagamento válido por atendimento. **Sem DELETE para ninguém.**
- **Gatilhos** impõem: insert só em atendimento particular vivo e com o valor dele; carimbos só a partir de "válido", uma vez, com quem/quando vindos do banco (`auth.uid()`, `now()`); "devolvido" e "transferido" só se o atendimento estiver cancelado ou com falta; "desfazer" só pelo admin.
- **RLS:** admin lê e escreve tudo; recepção lê tudo, registra, devolve e transfere, **não desfaz**; **profissional sem política** (nem valor, nem pagamento, nem a existência); política `RESTRICTIVE` `aal2`; REVOKE de `anon`/`PUBLIC`; grants mínimos. Teste de RLS por perfil (`harness.shared`).
- **Atendimentos antigos do dev sem linha de valor:** ficam fora das listas (sem forma registrada). Produção ainda não existe, então não há dado real a migrar.

## Telas
- **Agendar** (gaveta da agenda, criar série): campo "Forma de atendimento" (Particular / convênio do paciente) e o **valor** que será cobrado, só para a equipe.
- **Detalhe do atendimento** (gaveta da agenda, só equipe): forma, valor, situação ("Pendente", "Pago em 12/03 · Dinheiro", "A devolver", "Devolvido em…", "Convênio X") e as ações permitidas ao papel: Registrar pagamento, Trocar forma, Marcar como devolvido, Usar em outro atendimento, Desfazer (admin). O profissional continua sem ver nada disso.
- **`/financeiro`** (admin e recepção; já no menu e na matriz de acesso): três listas com filtro por período e profissional:
  - **Pendentes:** realizados sem pagamento (a receber) e, separados, os agendados ainda não pagos. **Por padrão mostra todos, de qualquer data** (o período só restringe), para nenhuma dívida antiga sumir da vista.
  - **A devolver:** com as ações Devolvido e Usar em outro atendimento. **Também mostra todos por padrão.**
  - **Recebidos:** padrão o mês corrente. **Entrou** = pagamentos com recebimento no período que não foram desfeitos nem transferidos (o pagamento criado por transferência conta, com a data de recebimento original: o dinheiro entra uma vez só); devolvidos **contam** como entrada na data em que entraram. **Devolvido** = soma das devoluções com data no período. Mostra **entrou, devolvido e líquido**, e o entrou **por forma** (quanto em dinheiro, PIX, etc.).
  - Cada linha: data do atendimento, paciente, profissional, serviço, valor, situação. Paciente pelo nome (a tela é da equipe; nenhum dado de paciente na URL: filtros são período e profissional).

## Fora de escopo (5A)
Dashboard e indicadores (5B); recibo impresso; pagamento parcial ou parcelado; pagar várias sessões de uma vez; pacote pré-pago com saldo (fora do MVP no PRD); desconto ou edição de valor por atendimento; controle de convênio (a receber, glosa, lote); nota fiscal e TISS; repasse aos profissionais; fechamento de caixa; exportação.

## Anti-objetivos (falharia mesmo "funcionando")
- O profissional ver valor, pagamento ou a existência de cobrança.
- Um pagamento sumir em silêncio (sem DELETE; desfazer e transferir deixam rastro).
- Dinheiro recebido de atendimento cancelado ou faltado sem aparecer em "A devolver".
- Total de "Recebidos" contar pagamento desfeito, devolvido ou transferido duas vezes.

## Minhas chamadas (o dono corrige se discordar)
- Formas de pagamento: Dinheiro, PIX, Cartão de débito, Cartão de crédito.
- Data do recebimento separada da data do registro (o registro pode ser feito depois).
- Transferência só para destino de **mesmo valor**; valor diferente = devolver e pagar de novo.
- Convênio sem valor de tabela não bloqueia o agendamento.
- Trocar a forma recalcula o valor pelo catálogo vigente.
- Lista de espera agenda com a forma padrão do paciente.
- Sem selo de "pendente" nos cartões da agenda nesta fase (só na gaveta e no Financeiro).
- "Recebidos" agrupa pela data do recebimento; "Pendentes" pela data do atendimento.
- Totais de "Recebidos" em regime de caixa (entrou, devolvido, líquido), contando a transferência uma vez só (ver Telas).
- Desfazer um pagamento de transferência reabre o de origem como "A devolver".
- Renovar a série herda a forma da sessão mais recente; lista de espera sem preço falha com mensagem (sem filtrar candidatos).
- "Pendentes" e "A devolver" sem corte de período por padrão.

## Deixado ao construtor (confirmado na leitura independente)
- **Corrida entre pagar e cancelar o mesmo atendimento:** registrar pagamento, carimbar devolução/transferência e mudar o status do atendimento tomam a **mesma trava da linha do atendimento** (ou trava equivalente), para o gatilho ler o status certo dentro da transação.

## Deixado ao construtor
Nomes de tabelas, colunas, funções e componentes; divisão das migrações; desenho exato dos gatilhos e da mensagem de cada recusa (valores como `denied`, `not-found`, `busy`, nunca o erro do banco); paginação das listas; como o seletor de "outro atendimento" lista os candidatos (provavelmente os próximos atendimentos elegíveis do mesmo paciente).

## Testes exigidos (AGENTS: financeiro é obrigatório)
Regras puras da situação da cobrança e dos totais (cada linha da tabela acima); gatilhos (transições permitidas e recusadas, inclusive "devolver" com atendimento vivo e transferência para destino inválido) em tabela temporária quando precisar de teste "sozinho"; RLS por perfil (profissional não lê nada; recepção não desfaz); dados (agendar particular sem preço recusa; convênio sem preço segue; troca de forma com pagamento recusa); ações com `requireRole`; e2e: recepção registra pagamento, cancela → "A devolver" → "Devolvido"; transferência; admin desfaz; profissional não vê valor nem Financeiro.
