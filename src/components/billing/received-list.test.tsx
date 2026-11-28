import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { formatBRL as formatMoney } from "@/lib/money";
import type { ReceivedRow } from "@/server/billing/finance-queries";

import { ReceivedList } from "./received-list";

const row = (over: Partial<ReceivedRow> = {}): ReceivedRow => ({
  appointmentId: "11111111-1111-4111-8111-111111111111",
  patientId: "22222222-2222-4222-8222-222222222222",
  patientName: "Paciente Fictício Um",
  professionalName: "Profissional Fictício",
  serviceName: "Sessão de fisioterapia",
  status: "done",
  startsAt: new Date("2031-07-08T13:00:00Z"),
  endsAt: new Date("2031-07-08T14:00:00Z"),
  paymentId: "33333333-3333-4333-8333-333333333333",
  amountCents: 15000,
  method: "pix",
  paidOn: "2031-07-08",
  refundedOn: null,
  transferred: false,
  ...over,
});

const totals = {
  inCents: 52000,
  refundedCents: 12000,
  netCents: 40000,
  byMethod: { cash: 10000, pix: 25000, debit_card: 7000, credit_card: 10000 },
};

// O matcher do Testing Library troca o espaço sem quebra do Intl por espaço comum; o esperado também.
const formatBRL = (cents: number) => formatMoney(cents).replace(/ /g, " ");

afterEach(cleanup);

describe("ReceivedList", () => {
  it("shows the three totals formatted in BRL, separated by a middle dot", () => {
    render(<ReceivedList rows={[row()]} totals={totals} />);
    expect(
      screen.getByText(`Entrou ${formatBRL(52000)} · Devolvido ${formatBRL(12000)} · Líquido ${formatBRL(40000)}`),
    ).toBeTruthy();
  });

  it("shows the four payment methods with their totals", () => {
    render(<ReceivedList rows={[row()]} totals={totals} />);
    const byMethod = screen.getByRole("list", { name: "Entrou por forma de pagamento" });
    const items = within(byMethod).getAllByRole("listitem");
    expect(items.map((item) => item.textContent?.replace(/ /g, " "))).toEqual([
      `Dinheiro${formatBRL(10000)}`,
      `PIX${formatBRL(25000)}`,
      `Cartão de débito${formatBRL(7000)}`,
      `Cartão de crédito${formatBRL(10000)}`,
    ]);
  });

  it("lists each payment with patient, method, amount and refund date", () => {
    render(<ReceivedList rows={[row({ refundedOn: "2031-07-09" })]} totals={totals} />);
    expect(screen.getByRole("link", { name: "Paciente Fictício Um" })).toBeTruthy();
    expect(screen.getByText(/Pago em 08\/07\/2031 · PIX/)).toBeTruthy();
    expect(screen.getByText(/Devolvido em 09\/07\/2031/)).toBeTruthy();
    expect(screen.getByText(formatBRL(15000))).toBeTruthy();
  });

  it("marks a payment that came from another appointment", () => {
    render(<ReceivedList rows={[row({ transferred: true })]} totals={totals} />);
    expect(screen.getByText(/Valor vindo de outro atendimento/)).toBeTruthy();
  });

  it("keeps the totals and shows the empty state when there are no rows", () => {
    render(<ReceivedList rows={[]} totals={{ ...totals, inCents: 0, refundedCents: 0, netCents: 0 }} />);
    expect(screen.getByText("Nenhum pagamento no período.")).toBeTruthy();
  });

  it("falls back to a dash when the patient was removed", () => {
    render(<ReceivedList rows={[row({ patientName: null })]} totals={totals} />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("—")).toBeTruthy();
  });
});
