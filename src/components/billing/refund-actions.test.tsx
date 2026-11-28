import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  refundPaymentAction: vi.fn(),
  transferPaymentAction: vi.fn(),
  transferTargetsAction: vi.fn(),
}));
// As ações são "use server" (só rodam no servidor): aqui entram dublês com o mesmo contrato.
vi.mock("@/server/billing/actions", () => mocks);

import { RefundActions } from "./refund-actions";

const PAYMENT = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  mocks.transferTargetsAction.mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const renderActions = () => render(<RefundActions paymentId={PAYMENT} today="2031-07-09" />);

describe("RefundActions focus", () => {
  it("moves focus into the refund form when it opens", () => {
    renderActions();
    fireEvent.click(screen.getByRole("button", { name: "Marcar como devolvido" }));
    const panel = screen.getByRole("group", { name: "Marcar como devolvido" });
    expect(document.activeElement).toBe(panel);
  });

  it("returns focus to the refund button on Voltar", () => {
    renderActions();
    fireEvent.click(screen.getByRole("button", { name: "Marcar como devolvido" }));
    fireEvent.click(screen.getByRole("button", { name: "Voltar" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Marcar como devolvido" }));
  });

  it("moves focus into the transfer panel when it opens, even while targets load", async () => {
    renderActions();
    fireEvent.click(screen.getByRole("button", { name: "Usar em outro atendimento" }));
    const panel = screen.getByRole("group", { name: "Usar em outro atendimento" });
    expect(document.activeElement).toBe(panel);
    await waitFor(() => expect(screen.getByRole("button", { name: "Voltar" })).toBeTruthy());
    expect(panel.contains(document.activeElement)).toBe(true);
  });

  it("returns focus to the transfer button on Voltar", async () => {
    renderActions();
    fireEvent.click(screen.getByRole("button", { name: "Usar em outro atendimento" }));
    fireEvent.click(await screen.findByRole("button", { name: "Voltar" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Usar em outro atendimento" }));
  });
});
