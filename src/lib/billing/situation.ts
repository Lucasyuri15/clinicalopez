import type { AppointmentStatus } from "@/lib/appointments/status";

import { PAYMENT_METHODS, type Payer, type PaymentMethod, type PaymentRecord } from "./methods";

/**
 * Situação da cobrança de um atendimento (spec da 5A, tabela de situações). PURO: o servidor lê os
 * pagamentos e o pagador; aqui só se decide o que mostrar. O banco é a barreira dos dados.
 */
export type ChargeSituation =
  | { kind: "none" }
  | { kind: "insurance" }
  | { kind: "pending"; due: boolean }
  | { kind: "paid"; payment: PaymentRecord }
  | { kind: "to-refund"; payment: PaymentRecord };

/**
 * O pagamento "aberto" do atendimento: não desfeito, não devolvido e SEM destino vivo (nenhum outro
 * pagamento não desfeito com `transferredFrom` igual ao id dele; origem cujo destino foi desfeito
 * volta a ser aberta). A lista pode trazer destinos de outros atendimentos, que só servem para tirar
 * a origem; informe `appointmentId` para que pagamento de outro atendimento nunca seja o aberto.
 */
export function livePayment(payments: readonly PaymentRecord[], appointmentId?: string): PaymentRecord | null {
  const transferredOut = new Set<string>();
  for (const p of payments) {
    if (p.undoneAt === null && p.transferredFrom !== null) transferredOut.add(p.transferredFrom);
  }
  return (
    payments.find(
      (p) =>
        (appointmentId === undefined || p.appointmentId === appointmentId) &&
        p.undoneAt === null &&
        p.refundedOn === null &&
        !transferredOut.has(p.id),
    ) ?? null
  );
}

export function chargeSituation(input: {
  status: AppointmentStatus;
  payer: Payer | null;
  live: PaymentRecord | null;
}): ChargeSituation {
  const { status, payer, live } = input;
  if (payer === null) return { kind: "none" };
  if (payer.insuranceId !== null) return { kind: "insurance" };

  const closed = status === "cancelled" || status === "no_show";
  if (live !== null) return closed ? { kind: "to-refund", payment: live } : { kind: "paid", payment: live };

  // Particular sem valor (serviço sem preço cadastrado ou valor 0): não há o que cobrar.
  if (payer.priceCents === null || payer.priceCents <= 0) return { kind: "none" };
  if (closed) return { kind: "none" };
  return { kind: "pending", due: status === "done" };
}

type ReceivedRow = {
  amountCents: number;
  method: PaymentMethod;
  paidOn: string;
  refundedOn: string | null;
  /** Falso para origem com destino vivo e para pagamento desfeito: a consulta decide. */
  counts: boolean;
};

const within = (date: string, period: { from: string; to: string }) => date >= period.from && date <= period.to;

/**
 * Totais do período: "entrou" pela data do pagamento, "devolvido" pela data da devolução (as duas
 * dentro do período, bordas incluídas); líquido = entrou - devolvido. Só `counts` entra, e por isso
 * o dinheiro de uma cadeia de transferências é contado uma única vez.
 */
export function receivedTotals(
  rows: readonly ReceivedRow[],
  period: { from: string; to: string },
): { inCents: number; refundedCents: number; netCents: number; byMethod: Record<PaymentMethod, number> } {
  const byMethod = Object.fromEntries(PAYMENT_METHODS.map((m) => [m, 0])) as Record<PaymentMethod, number>;
  let inCents = 0;
  let refundedCents = 0;
  for (const row of rows) {
    if (!row.counts) continue;
    if (within(row.paidOn, period)) {
      inCents += row.amountCents;
      byMethod[row.method] += row.amountCents;
    }
    if (row.refundedOn !== null && within(row.refundedOn, period)) refundedCents += row.amountCents;
  }
  return { inCents, refundedCents, netCents: inCents - refundedCents, byMethod };
}
