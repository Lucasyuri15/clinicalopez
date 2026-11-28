import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { formatBRL as formatMoney } from "@/lib/money";
import type { PendingRow } from "@/server/billing/finance-queries";

import { PendingList } from "./pending-list";

let n = 0;
const row = (over: Partial<PendingRow> = {}): PendingRow => {
  n += 1;
  return {
    appointmentId: `11111111-1111-4111-8111-${String(n).padStart(12, "0")}`,
    patientId: "22222222-2222-4222-8222-222222222222",
    patientName: `Paciente Fictício ${n}`,
    professionalName: "Profissional Fictício",
    serviceName: "Sessão de fisioterapia",
    status: "done",
    startsAt: new Date("2031-07-08T13:00:00Z"),
    endsAt: new Date("2031-07-08T14:00:00Z"),
    priceCents: 10000,
    due: true,
    ...over,
  };
};

// O matcher do Testing Library troca o espaço sem quebra do Intl por espaço comum; o esperado também.
const formatBRL = (cents: number) => formatMoney(cents).replace(/ /g, " ");

afterEach(cleanup);

describe("PendingList", () => {
  it("separates done appointments from scheduled ones", () => {
    render(
      <PendingList
        rows={[row({ priceCents: 10000 }), row({ priceCents: 5000 }), row({ due: false, status: "scheduled", priceCents: 7000 })]}
      />,
    );
    const done = screen.getByRole("region", { name: "Atendimentos realizados sem pagamento" });
    const scheduled = screen.getByRole("region", { name: "Agendados ainda não pagos" });
    expect(within(done).getAllByRole("listitem")).toHaveLength(2);
    expect(within(scheduled).getAllByRole("listitem")).toHaveLength(1);
  });

  it("sums only the done appointments in the total", () => {
    render(
      <PendingList
        rows={[row({ priceCents: 10000 }), row({ priceCents: 5000 }), row({ due: false, status: "scheduled", priceCents: 7000 })]}
      />,
    );
    const done = screen.getByRole("region", { name: "Atendimentos realizados sem pagamento" });
    expect(within(done).getByText(`Total a receber: ${formatBRL(15000)}`)).toBeTruthy();
    expect(screen.queryByText(new RegExp(formatBRL(22000).replace(/\u00a0/g, "\s")))).toBeNull();
  });

  it("omits a group that has no rows", () => {
    render(<PendingList rows={[row({ due: false, status: "scheduled" })]} />);
    expect(screen.queryByRole("region", { name: "Atendimentos realizados sem pagamento" })).toBeNull();
    expect(screen.getByRole("region", { name: "Agendados ainda não pagos" })).toBeTruthy();
  });

  it("shows the empty state", () => {
    render(<PendingList rows={[]} />);
    expect(screen.getByText("Nenhum atendimento pendente.")).toBeTruthy();
  });

  it("shows price, patient link and date of each row", () => {
    render(<PendingList rows={[row({ priceCents: 12345, patientName: "Paciente Fictício X" })]} />);
    expect(screen.getByRole("link", { name: "Paciente Fictício X" })).toBeTruthy();
    expect(screen.getByText(formatBRL(12345))).toBeTruthy();
    expect(screen.getByText(/08\/07\/2031/)).toBeTruthy();
  });
});
