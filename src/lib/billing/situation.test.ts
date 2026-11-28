import { describe, expect, it } from "vitest";

import { type AppointmentStatus } from "@/lib/appointments/status";

import type { Payer, PaymentRecord } from "./methods";
import { chargeSituation, livePayment, receivedTotals } from "./situation";

const payment = (over: Partial<PaymentRecord> = {}): PaymentRecord => ({
  id: "p1",
  appointmentId: "a1",
  amountCents: 15000,
  method: "pix",
  paidOn: "2031-07-07",
  undoneAt: null,
  refundedOn: null,
  transferredFrom: null,
  ...over,
});

const particular: Payer = { insuranceId: null, insuranceName: null, priceCents: 15000 };
const insurance: Payer = { insuranceId: "i1", insuranceName: "Convênio Fictício", priceCents: null };

const situation = (status: AppointmentStatus, payer: Payer | null, live: PaymentRecord | null = null) =>
  chargeSituation({ status, payer, live });

describe("chargeSituation (tabela da spec)", () => {
  it.each(["scheduled", "confirmed"] as const)("%s sem pagamento: pendente, ainda não vencida", (status) => {
    expect(situation(status, particular)).toEqual({ kind: "pending", due: false });
  });

  it("realizado sem pagamento: pendente e a receber", () => {
    expect(situation("done", particular)).toEqual({ kind: "pending", due: true });
  });

  it("realizado com pagamento: pago", () => {
    const live = payment();
    expect(situation("done", particular, live)).toEqual({ kind: "paid", payment: live });
  });

  it.each(["scheduled", "confirmed"] as const)("%s com pagamento: pago (adiantado)", (status) => {
    const live = payment();
    expect(situation(status, particular, live)).toEqual({ kind: "paid", payment: live });
  });

  it.each(["cancelled", "no_show"] as const)("%s sem pagamento: nenhuma cobrança", (status) => {
    expect(situation(status, particular)).toEqual({ kind: "none" });
  });

  it.each(["cancelled", "no_show"] as const)("%s com pagamento: a devolver", (status) => {
    const live = payment();
    expect(situation(status, particular, live)).toEqual({ kind: "to-refund", payment: live });
  });

  it.each(["scheduled", "confirmed", "done", "no_show", "cancelled"] as const)(
    "convênio (%s): só registrado, sem cobrança",
    (status) => {
      expect(situation(status, insurance)).toEqual({ kind: "insurance" });
    },
  );

  it("atendimento antigo, sem pagador: nenhuma cobrança", () => {
    expect(situation("done", null)).toEqual({ kind: "none" });
  });

  it("particular com valor 0: nenhuma cobrança", () => {
    expect(situation("done", { ...particular, priceCents: 0 })).toEqual({ kind: "none" });
  });
});

describe("livePayment", () => {
  it("devolve o pagamento aberto", () => {
    const p = payment();
    expect(livePayment([p])).toBe(p);
  });

  it("lista vazia: nenhum", () => {
    expect(livePayment([])).toBeNull();
  });

  it("desfeito não conta", () => {
    expect(livePayment([payment({ undoneAt: new Date("2031-07-08T12:00:00Z") })])).toBeNull();
  });

  it("devolvido não conta", () => {
    expect(livePayment([payment({ refundedOn: "2031-07-08" })])).toBeNull();
  });

  it("origem com destino vivo não conta; o destino sim", () => {
    const origin = payment({ id: "o", appointmentId: "a1" });
    const target = payment({ id: "t", appointmentId: "a2", transferredFrom: "o" });
    // A lista do atendimento a1 traz também o destino (que é de a2): só serve para tirar a origem.
    expect(livePayment([origin, target], "a1")).toBeNull();
    expect(livePayment([origin, target], "a2")).toBe(target);
    expect(livePayment([target])).toBe(target);
  });

  it("com o atendimento informado, pagamento de outro atendimento nunca é o aberto", () => {
    expect(livePayment([payment({ appointmentId: "a2" })], "a1")).toBeNull();
  });

  it("origem cujo destino foi desfeito volta a contar", () => {
    const origin = payment({ id: "o" });
    const target = payment({
      id: "t",
      appointmentId: "a2",
      transferredFrom: "o",
      undoneAt: new Date("2031-07-09T12:00:00Z"),
    });
    expect(livePayment([origin, target])).toBe(origin);
  });
});

describe("receivedTotals", () => {
  const period = { from: "2031-07-01", to: "2031-07-31" };
  const row = (over: Partial<Parameters<typeof receivedTotals>[0][number]> = {}) => ({
    amountCents: 10000,
    method: "pix" as const,
    paidOn: "2031-07-10",
    refundedOn: null,
    counts: true,
    ...over,
  });

  it("sem linhas: tudo zero", () => {
    expect(receivedTotals([], period)).toEqual({
      inCents: 0,
      refundedCents: 0,
      netCents: 0,
      byMethod: { cash: 0, pix: 0, debit_card: 0, credit_card: 0 },
    });
  });

  it("pagamento no período entra, inclusive nas bordas", () => {
    const totals = receivedTotals(
      [row({ paidOn: "2031-07-01" }), row({ paidOn: "2031-07-31", amountCents: 500 })],
      period,
    );
    expect(totals.inCents).toBe(10500);
  });

  it("pagamento fora do período não entra", () => {
    expect(receivedTotals([row({ paidOn: "2031-06-30" }), row({ paidOn: "2031-08-01" })], period).inCents).toBe(0);
  });

  it("devolvido entra em 'in' pela data do pagamento e em 'refunded' pela data da devolução", () => {
    const totals = receivedTotals([row({ refundedOn: "2031-07-20" })], period);
    expect(totals).toMatchObject({ inCents: 10000, refundedCents: 10000, netCents: 0 });
  });

  it("devolução fora do período não entra em 'refunded'", () => {
    const totals = receivedTotals([row({ refundedOn: "2031-08-02" })], period);
    expect(totals).toMatchObject({ inCents: 10000, refundedCents: 0, netCents: 10000 });
  });

  it("pago antes do período e devolvido dentro dele: só 'refunded' (líquido negativo)", () => {
    const totals = receivedTotals([row({ paidOn: "2031-06-20", refundedOn: "2031-07-05" })], period);
    expect(totals).toMatchObject({ inCents: 0, refundedCents: 10000, netCents: -10000 });
  });

  it("counts:false fica fora de tudo", () => {
    const totals = receivedTotals([row({ counts: false, refundedOn: "2031-07-20" })], period);
    expect(totals).toMatchObject({ inCents: 0, refundedCents: 0, netCents: 0 });
  });

  it("byMethod soma só 'in', por forma de pagamento", () => {
    const totals = receivedTotals(
      [
        row({ method: "cash", amountCents: 3000 }),
        row({ method: "cash", amountCents: 2000, refundedOn: "2031-07-12" }),
        row({ method: "credit_card", amountCents: 7000 }),
        row({ method: "pix", paidOn: "2031-06-01" }),
      ],
      period,
    );
    expect(totals.byMethod).toEqual({ cash: 5000, pix: 0, debit_card: 0, credit_card: 7000 });
    expect(totals.inCents).toBe(12000);
    expect(totals.refundedCents).toBe(2000);
    expect(totals.netCents).toBe(10000);
  });

  it("cadeia de transferência: origem (counts:false) + destino (counts:true) contam uma vez", () => {
    const totals = receivedTotals([row({ counts: false }), row({ counts: true })], period);
    expect(totals.inCents).toBe(10000);
    expect(totals.byMethod.pix).toBe(10000);
  });
});
