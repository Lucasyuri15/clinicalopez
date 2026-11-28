import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgendaItem } from "@/server/appointments/queries";
import type { Charge } from "@/server/billing/queries";

// As ações são "use server" (só rodam no servidor): aqui entram dublês com o mesmo contrato.
vi.mock("@/server/appointments/actions", () => ({
  cancelAppointmentAction: vi.fn(),
  changeStatusAction: vi.fn(),
  rescheduleAppointmentAction: vi.fn(),
}));
vi.mock("@/server/appointments/series-actions", () => ({
  cancelSeriesFromAction: vi.fn(),
  previewRenewalAction: vi.fn(),
  renewSeriesAction: vi.fn(),
  rescheduleSeriesFromAction: vi.fn(),
}));
vi.mock("@/server/waitlist/actions", () => ({ bookFromWaitlistAction: vi.fn() }));
vi.mock("@/server/billing/actions", () => ({
  registerPaymentAction: vi.fn(),
  undoPaymentAction: vi.fn(),
  refundPaymentAction: vi.fn(),
  transferPaymentAction: vi.fn(),
  changePayerAction: vi.fn(),
  transferTargetsAction: vi.fn(),
  payerOptionsAction: vi.fn(),
}));

import { AppointmentSheet } from "./appointment-sheet";

const item: AgendaItem = {
  id: "11111111-1111-4111-8111-111111111111",
  professionalId: "0b9f3b2c-5d7e-4f10-8a6b-3c2d1e0f9a88",
  professionalName: "Profissional Fictício",
  specialty: "physiotherapy",
  patientId: "22222222-2222-4222-8222-222222222222",
  patientName: "Paciente Fictício",
  serviceId: "33333333-3333-4333-8333-333333333333",
  serviceName: "Sessão",
  startsAt: new Date("2031-07-10T12:00:00Z"),
  endsAt: new Date("2031-07-10T12:50:00Z"),
  status: "scheduled",
  cancelReason: null,
};

const charge: Charge = {
  appointmentId: item.id,
  payer: { insuranceId: null, insuranceName: null, priceCents: 15000 },
  situation: { kind: "pending", due: false },
  history: [],
};

afterEach(cleanup);
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

function open(role: "admin" | "reception" | "professional", withCharge: Charge | undefined) {
  render(
    <AppointmentSheet item={item} role={role} charge={withCharge} today="2031-07-09" triggerClassName="" triggerLabel="Abrir">
      Cartão
    </AppointmentSheet>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Abrir" }));
}

describe("AppointmentSheet: cobrança", () => {
  it("a equipe vê a cobrança na gaveta", async () => {
    open("reception", charge);
    expect(await screen.findByRole("heading", { name: "Cobrança" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Registrar pagamento" })).toBeInTheDocument();
  });

  it("sem cobrança informada, a gaveta não mostra a seção", async () => {
    open("admin", undefined);
    await screen.findByText("Situação");
    expect(screen.queryByRole("heading", { name: "Cobrança" })).not.toBeInTheDocument();
  });

  it("o profissional não monta a cobrança nem se um charge chegar por engano", async () => {
    open("professional", charge);
    await screen.findByText("Situação");
    expect(screen.queryByRole("heading", { name: "Cobrança" })).not.toBeInTheDocument();
    expect(screen.queryByText("Particular")).not.toBeInTheDocument();
    expect(screen.queryByText(/Pendente/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Registrar pagamento" })).not.toBeInTheDocument();
  });
});
