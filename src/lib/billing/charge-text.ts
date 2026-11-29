import { formatDateBR, zonedToUtc } from "@/lib/datetime";
import { formatBRL } from "@/lib/money";

import { PAYMENT_METHOD_LABELS, type Payer, type PaymentRecord } from "./methods";
import type { ChargeSituation } from "./situation";

/**
 * Textos da cobrança na gaveta do atendimento (spec da 5A, "Telas"). PURO: só formata o que o servidor
 * já decidiu. Datas de calendário ("AAAA-MM-DD") são mostradas pelo meio-dia de Brasília para nunca
 * escorregarem de dia.
 */
const calendarDate = (date: string) => formatDateBR(zonedToUtc(date, "12:00"));

export const chargeFormText = (payer: Payer): string =>
  payer.insuranceId === null ? "Particular" : `Convênio ${payer.insuranceName ?? ""}`.trim();

export const chargeValueText = (payer: Payer): string =>
  payer.priceCents === null ? "sem valor de tabela" : formatBRL(payer.priceCents);

/**
 * Sem cobrança ativa, o que sobrou no histórico DESTE atendimento (do mais antigo ao mais novo): o mais recente não desfeito vale. Devolvido: "Devolvido em ...". Nem desfeito nem devolvido
 * e sem ser o pagamento aberto: o valor tem destino vivo em outro atendimento ("Usado em outro
 * atendimento"; o pagamento aberto nunca cai aqui, porque a situação seria outra).
 */
export function noneSituationText(history: readonly PaymentRecord[], appointmentId: string): string | null {
  // Destinos de transferência de outros atendimentos podem vir na lista: só valem os pagamentos DESTE.
  const latest = [...history].reverse().find((p) => p.appointmentId === appointmentId && p.undoneAt === null);
  if (!latest) return null;
  return latest.refundedOn !== null ? `Devolvido em ${calendarDate(latest.refundedOn)}` : "Usado em outro atendimento";
}

/** A situação em texto, ou `null` quando não há o que dizer (convênio, ou sem cobrança e sem histórico). */
export function situationText(
  situation: ChargeSituation,
  history: readonly PaymentRecord[],
  appointmentId: string,
): string | null {
  switch (situation.kind) {
    case "pending":
      return situation.due ? "Pendente (a receber)" : "Pendente";
    case "paid":
      return `Pago em ${calendarDate(situation.payment.paidOn)} · ${PAYMENT_METHOD_LABELS[situation.payment.method]}`;
    case "to-refund":
      return "A devolver";
    case "insurance":
      return null;
    case "none":
      return noneSituationText(history, appointmentId);
  }
}

export type HistoryNote = { id: string; text: string };

/**
 * Notas curtas do histórico: pagamentos desfeitos (e quando) e valores que vieram de outro atendimento.
 * O pagamento comum já está na situação. O registro não traz quem lançou: só a data entra.
 */
export function chargeHistoryNotes(history: readonly PaymentRecord[]): HistoryNote[] {
  const notes: HistoryNote[] = [];
  for (const p of history) {
    const what = `${PAYMENT_METHOD_LABELS[p.method]} · ${formatBRL(p.amountCents)}`;
    if (p.undoneAt !== null) {
      notes.push({ id: p.id, text: `Pagamento desfeito em ${formatDateBR(p.undoneAt)} · ${what}` });
    } else if (p.transferredFrom !== null) {
      notes.push({ id: p.id, text: `Valor vindo de outro atendimento · ${what} · pago em ${calendarDate(p.paidOn)}` });
    }
  }
  return notes;
}
