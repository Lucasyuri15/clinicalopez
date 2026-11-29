import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  payerOptionsAction: vi.fn(),
  searchPatients: vi.fn(),
}));
// As ações são "use server" (só rodam no servidor): aqui entram dublês com o mesmo contrato.
vi.mock("@/server/billing/actions", () => ({ payerOptionsAction: mocks.payerOptionsAction }));
vi.mock("@/server/patients/actions", () => ({ searchPatients: mocks.searchPatients }));
vi.mock("@/server/appointments/actions", () => ({ createAppointmentAction: vi.fn() }));
vi.mock("@/server/appointments/series-actions", () => ({
  createSeriesAction: vi.fn(),
  previewSeriesAction: vi.fn(),
}));

import { AppointmentFormSheet, type BookableProfessional } from "./appointment-form-sheet";

const PATIENT = "11111111-1111-4111-8111-111111111111";
const PROFESSIONAL = "0b9f3b2c-5d7e-4f10-8a6b-3c2d1e0f9a88";
const SERVICE = "22222222-2222-4222-8222-222222222222";

const professionals: BookableProfessional[] = [
  {
    id: PROFESSIONAL,
    fullName: "Profissional Fictício",
    specialty: "physiotherapy",
    services: [{ id: SERVICE, name: "Sessão", durationMinutes: 50 }],
    grid: [],
  },
];

afterEach(cleanup);
beforeEach(() => {
  vi.resetAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  mocks.searchPatients.mockResolvedValue({
    items: [{ id: PATIENT, fullName: "Paciente Fictício", birthDate: "1990-01-01", active: true }],
    truncated: false,
  });
  mocks.payerOptionsAction.mockResolvedValue({
    default: "insurance",
    particular: { priceCents: 15000 },
    insurance: { name: "Saúde Fictícia", priceCents: 9000 },
  });
});

describe("AppointmentFormSheet: forma de atendimento", () => {
  it("só consulta o valor com paciente E serviço escolhidos, e manda a forma escolhida no envio", async () => {
    render(
      <AppointmentFormSheet professionals={professionals} defaultDate="2031-07-07" today="2031-07-01" defaultProfessionalId={PROFESSIONAL} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Agendar" }));
    const dialog = await screen.findByRole("dialog");

    fireEvent.change(within(dialog).getByRole("combobox", { name: "Serviço" }), { target: { value: SERVICE } });
    expect(mocks.payerOptionsAction).not.toHaveBeenCalled(); // falta o paciente

    fireEvent.change(within(dialog).getByRole("searchbox"), { target: { value: "Paci" } });
    fireEvent.click(await within(dialog).findByRole("button", { name: /Paciente Fictício/ }, { timeout: 2000 }));

    const insurance = await within(dialog).findByRole("radio", { name: /Convênio Saúde Fictícia/ });
    expect(mocks.payerOptionsAction).toHaveBeenCalledWith(PATIENT, SERVICE);
    expect(insurance).toBeChecked();

    fireEvent.click(within(dialog).getByRole("radio", { name: /^Particular/ }));
    const form = dialog.querySelector("form")!;
    expect(new FormData(form).get("payer")).toBe("particular");
    expect(new FormData(form).get("patientId")).toBe(PATIENT);
  });
});
