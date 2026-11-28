import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  refundPaymentAction: vi.fn(),
  undoPaymentAction: vi.fn(),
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

const renderActions = (role: "admin" | "reception" = "reception") =>
  render(<RefundActions paymentId={PAYMENT} today="2031-07-09" paidOn="2031-07-05" role={role} />);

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

describe("RefundActions: desfazer e data mínima", () => {
  it("o admin vê Desfazer pagamento; a recepção não", () => {
    const { unmount } = renderActions("reception");
    expect(screen.queryByRole("button", { name: "Desfazer pagamento" })).not.toBeInTheDocument();
    unmount();
    renderActions("admin");
    expect(screen.getByRole("button", { name: "Desfazer pagamento" })).toBeInTheDocument();
  });

  it("desfazer pede confirmação, envia o id do pagamento e devolve o foco ao botão ao voltar", async () => {
    mocks.undoPaymentAction.mockResolvedValue({ success: true });
    renderActions("admin");
    fireEvent.click(screen.getByRole("button", { name: "Desfazer pagamento" }));
    expect(document.activeElement).toBe(screen.getByRole("group", { name: "Desfazer pagamento" }));
    expect(screen.getByText("O pagamento ficará no histórico como desfeito.")).toBeInTheDocument();
    expect(mocks.undoPaymentAction).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Voltar" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Desfazer pagamento" }));

    fireEvent.click(screen.getByRole("button", { name: "Desfazer pagamento" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    await waitFor(() => expect(mocks.undoPaymentAction).toHaveBeenCalledTimes(1));
    const formData = mocks.undoPaymentAction.mock.calls[0]![1] as FormData;
    expect(Object.fromEntries(formData.entries())).toEqual({ paymentId: PAYMENT });
  });

  it("a data da devolução não aceita dia anterior ao pagamento (min) nem futuro (max)", () => {
    renderActions();
    fireEvent.click(screen.getByRole("button", { name: "Marcar como devolvido" }));
    const input = screen.getByLabelText("Data da devolução");
    expect(input).toHaveAttribute("min", "2031-07-05");
    expect(input).toHaveAttribute("max", "2031-07-09");
  });
});
