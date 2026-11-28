import { describe, expect, it } from "vitest";

import { formatBRL } from "@/lib/money";

import { chargeFormText, chargeHistoryNotes, chargeValueText, noneSituationText, situationText } from "./charge-text";
import type { Payer, PaymentRecord } from "./methods";

const payment = (over: Partial<PaymentRecord> = {}): PaymentRecord => ({
  id: "p1",
  appointmentId: "a1",
  amountCents: 15000,
  method: "cash",
  paidOn: "2031-07-12",
  undoneAt: null,
  refundedOn: null,
  transferredFrom: null,
  ...over,
});

const particular: Payer = { insuranceId: null, insuranceName: null, priceCents: 15000 };
const insurance: Payer = { insuranceId: "i1", insuranceName: "Convênio Fictício", priceCents: 9000 };

describe("chargeFormText e chargeValueText", () => {
  it("particular e convênio com o nome", () => {
    expect(chargeFormText(particular)).toBe("Particular");
    expect(chargeFormText(insurance)).toBe("Convênio Convênio Fictício");
  });

  it("valor em reais ou 'sem valor de tabela'", () => {
    expect(chargeValueText(particular)).toBe(formatBRL(15000));
    expect(chargeValueText({ ...particular, priceCents: null })).toBe("sem valor de tabela");
  });
});

describe("situationText", () => {
  it("pendente a receber (atendimento realizado) e pendente", () => {
    expect(situationText({ kind: "pending", due: true }, [], "a1")).toBe("Pendente (a receber)");
    expect(situationText({ kind: "pending", due: false }, [], "a1")).toBe("Pendente");
  });

  it("pago: data de calendário sem escorregar de dia, separador ponto médio e forma", () => {
    expect(situationText({ kind: "paid", payment: payment() }, [], "a1")).toBe("Pago em 12/07/2031 · Dinheiro");
    expect(situationText({ kind: "paid", payment: payment({ method: "credit_card" }) }, [], "a1")).toBe(
      "Pago em 12/07/2031 · Cartão de crédito",
    );
  });

  it("a devolver", () => {
    expect(situationText({ kind: "to-refund", payment: payment() }, [], "a1")).toBe("A devolver");
  });

  it("convênio não tem situação de pagamento", () => {
    expect(situationText({ kind: "insurance" }, [], "a1")).toBeNull();
  });

  it("sem cobrança e sem pagamento: nada a dizer", () => {
    expect(situationText({ kind: "none" }, [], "a1")).toBeNull();
  });

  it("sem cobrança, com pagamento devolvido: 'Devolvido em ...'", () => {
    expect(situationText({ kind: "none" }, [payment({ refundedOn: "2031-07-20" })], "a1")).toBe("Devolvido em 20/07/2031");
  });

  it("sem cobrança, com pagamento que foi para outro atendimento: 'Usado em outro atendimento'", () => {
    expect(situationText({ kind: "none" }, [payment()], "a1")).toBe("Usado em outro atendimento");
  });
});

describe("noneSituationText", () => {
  it("pagamento desfeito não conta: nada a dizer", () => {
    expect(noneSituationText([payment({ undoneAt: new Date("2031-07-13T12:00:00Z") })], "a1")).toBeNull();
  });

  it("destino de outro atendimento na lista não descreve este", () => {
    const destination = payment({ id: "p9", appointmentId: "a2", transferredFrom: "p1", refundedOn: "2031-07-25" });
    expect(noneSituationText([payment(), destination], "a1")).toBe("Usado em outro atendimento");
  });

  it("vale o mais recente quando há mais de um", () => {
    const refunded = payment({ id: "p1", refundedOn: "2031-07-20" });
    const used = payment({ id: "p2" });
    expect(noneSituationText([refunded, used], "a1")).toBe("Usado em outro atendimento");
    expect(noneSituationText([used, refunded], "a1")).toBe("Devolvido em 20/07/2031");
  });
});

describe("chargeHistoryNotes", () => {
  it("lista desfeitos (com a data) e valores vindos de outro atendimento", () => {
    const notes = chargeHistoryNotes([
      payment({ id: "p1", undoneAt: new Date("2031-07-13T15:00:00Z") }),
      payment({ id: "p2", transferredFrom: "p0", method: "pix", paidOn: "2031-07-08" }),
    ]);
    expect(notes).toEqual([
      { id: "p1", text: `Pagamento desfeito em 13/07/2031 · Dinheiro · ${formatBRL(15000)}` },
      { id: "p2", text: `Valor vindo de outro atendimento · PIX · ${formatBRL(15000)} · pago em 08/07/2031` },
    ]);
  });

  it("pagamento comum não gera nota", () => {
    expect(chargeHistoryNotes([payment()])).toEqual([]);
  });

  it("nunca usa travessão", () => {
    const notes = chargeHistoryNotes([payment({ undoneAt: new Date("2031-07-13T15:00:00Z") })]);
    expect(JSON.stringify(notes)).not.toContain("\u2014");
  });
});
