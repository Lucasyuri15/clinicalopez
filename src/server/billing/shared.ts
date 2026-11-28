import "server-only";

import { asc, eq, inArray, or, sql, type AnyColumn, type SQL } from "drizzle-orm";

import type { PaymentMethod, PaymentRecord } from "@/lib/billing/methods";
import { withoutQueryDetails } from "@/server/db/pg-error";
import { appointmentPayments } from "@/server/db/schema";
import type { Tx } from "@/server/db/with-user";

/**
 * Peças comuns das consultas e gravações da cobrança. NADA daqui é para o profissional: quem chama
 * confere o papel antes (as consultas devolvem vazio sem tocar no banco).
 */

/** Teto de cada lista da tela de Financeiro (a tela avisa quando chega nele). */
export const LIST_LIMIT = 500;

/** A falha do banco sobe SEM a consulta e os parâmetros (podem trazer nome de paciente). */
export async function reading<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw withoutQueryDetails(error);
  }
}

const paymentColumns = {
  id: appointmentPayments.id,
  appointmentId: appointmentPayments.appointmentId,
  amountCents: appointmentPayments.amountCents,
  method: appointmentPayments.method,
  paidOn: appointmentPayments.paidOn,
  undoneAt: appointmentPayments.undoneAt,
  refundedOn: appointmentPayments.refundedOn,
  transferredFrom: appointmentPayments.transferredFrom,
};

type PaymentRow = {
  id: string;
  appointmentId: string;
  amountCents: number;
  method: string;
  paidOn: string;
  undoneAt: Date | null;
  refundedOn: string | null;
  transferredFrom: string | null;
};

/** O CHECK do banco garante que a forma é uma das quatro. */
export const toPaymentRecord = (row: PaymentRow): PaymentRecord => ({ ...row, method: row.method as PaymentMethod });

/**
 * Os pagamentos dos atendimentos informados MAIS os destinos de transferência de qualquer um deles
 * (vivem em outro atendimento, mas é por eles que a origem deixa de ser "aberta": `livePayment`).
 * Ordem de criação.
 */
export async function loadPayments(tx: Tx, appointmentIds: readonly string[]): Promise<PaymentRecord[]> {
  if (appointmentIds.length === 0) return [];
  const ids = [...appointmentIds];
  const own = tx
    .select({ id: appointmentPayments.id })
    .from(appointmentPayments)
    .where(inArray(appointmentPayments.appointmentId, ids));
  const rows = await tx
    .select(paymentColumns)
    .from(appointmentPayments)
    .where(or(inArray(appointmentPayments.appointmentId, ids), inArray(appointmentPayments.transferredFrom, own)))
    .orderBy(asc(appointmentPayments.createdAt), asc(appointmentPayments.id));
  return rows.map(toPaymentRecord);
}

/** Um pagamento por id (qualquer situação), ou `null`. */
export async function loadPayment(tx: Tx, paymentId: string): Promise<PaymentRecord | null> {
  const [row] = await tx.select(paymentColumns).from(appointmentPayments).where(eq(appointmentPayments.id, paymentId));
  return row ? toPaymentRecord(row) : null;
}

/**
 * SQL: o atendimento NÃO tem pagamento aberto (mesma definição de `livePayment` e dos gatilhos: não
 * desfeito, não devolvido e sem destino de transferência vivo). A consulta de fora PRECISA ter junção
 * (assim o Drizzle qualifica a coluna e a subconsulta não a confunde com a dela).
 */
export const hasNoLivePayment = (appointmentId: AnyColumn): SQL => sql`not exists (
  select 1 from public.appointment_payments lp
  where lp.appointment_id = ${appointmentId} and lp.undone_at is null and lp.refunded_at is null
    and not exists (select 1 from public.appointment_payments ld where ld.transferred_from = lp.id and ld.undone_at is null)
)`;

/** SQL: o pagamento não tem destino de transferência vivo (mesmo cuidado de `hasNoLivePayment`). */
export const hasNoLiveDestination = (paymentId: AnyColumn): SQL => sql`not exists (
  select 1 from public.appointment_payments ld where ld.transferred_from = ${paymentId} and ld.undone_at is null
)`;

/** SQL: a data do atendimento em Brasília (o período do Financeiro conta por ela). */
export const brasiliaDate = (instant: AnyColumn): SQL => sql`(${instant} at time zone 'America/Sao_Paulo')::date`;
