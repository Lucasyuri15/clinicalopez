import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AppointmentStatus } from "@/lib/appointments/status";
import type { PaymentRecord } from "@/lib/billing/methods";
import { chargeSituation, livePayment } from "@/lib/billing/situation";
import { formatBRL } from "@/lib/money";
import type { Charge } from "@/server/billing/queries";

const mocks = vi.hoisted(() => ({
  registerPaymentAction: vi.fn(),
  undoPaymentAction: vi.fn(),
  refundPaymentAction: vi.fn(),
  transferPaymentAction: vi.fn(),
  changePayerAction: vi.fn(),
  transferTargetsAction: vi.fn(),
  payerOptionsAction: vi.fn(),
}));
// As ações são "use server" (só rodam no servidor): aqui entram dublês com o mesmo contrato.
vi.mock("@/server/billing/actions", () => mocks);

import { ChargeSection } from "./charge-section";

const APPOINTMENT = "11111111-1111-4111-8111-111111111111";
const PAYMENT = "22222222-2222-4222-8222-222222222222";
const TARGET = "33333333-3333-4333-8333-333333333333";
const TODAY = "2031-07-09";

const payment = (over: Partial<PaymentRecord> = {}): PaymentRecord => ({
  id: PAYMENT,
  appointmentId: APPOINTMENT,
  amountCents: 15000,
  method: "cash",
  paidOn: "2031-07-12",
  undoneAt: null,
  refundedOn: null,
  transferredFrom: null,
  ...over,
});

const particular = { insuranceId: null, insuranceName: null, priceCents: 15000 };
const insurance = { insuranceId: "i1", insuranceName: "Saúde Fictícia", priceCents: 9000 };

function charge(
  status: AppointmentStatus,
  history: PaymentRecord[] = [],
  payer: Charge["payer"] = particular,
): Charge {
  return {
    appointmentId: APPOINTMENT,
    payer,
    situation: chargeSituation({ status, payer, live: livePayment(history, APPOINTMENT) }),
    history,
  };
}

function renderSection(c: Charge, role: "admin" | "reception" = "reception", status: AppointmentStatus = "scheduled") {
  return render(<ChargeSection charge={c} role={role} today={TODAY} patientId="p" serviceId="s" status={status} />);
}

afterEach(cleanup);
beforeEach(() => {
  vi.resetAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  for (const name of [
    "registerPaymentAction",
    "undoPaymentAction",
    "refundPaymentAction",
    "transferPaymentAction",
    "changePayerAction",
  ] as const) {
    mocks[name].mockResolvedValue({ success: true });
  }
});

describe("ChargeSection: o que mostra", () => {
  it("particular pendente a receber: forma, valor, situação e Registrar pagamento", () => {
    renderSection(charge("done"));
    expect(screen.getByText("Particular")).toBeInTheDocument();
    expect(screen.getByText(formatBRL(15000).replace(/\u00a0/g, " "))).toBeInTheDocument();
    expect(screen.getByText("Pendente (a receber)")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Registrar pagamento" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Desfazer pagamento" })).not.toBeInTheDocument();
  });

  it("atendimento ainda por vir: só 'Pendente'", () => {
    renderSection(charge("scheduled"));
    expect(screen.getByText("Pendente")).toBeInTheDocument();
    expect(screen.queryByText(/a receber/)).not.toBeInTheDocument();
  });

  it("sem valor de tabela quando o serviço não tem valor", () => {
    renderSection(charge("scheduled", [], { ...particular, priceCents: null }));
    expect(screen.getByText("sem valor de tabela")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Registrar pagamento" })).not.toBeInTheDocument();
  });

  it("pago: data e forma com ponto médio; a recepção não vê Desfazer, o admin vê", () => {
    const paid = charge("done", [payment()]);
    const { unmount } = renderSection(paid, "reception");
    expect(screen.getByText("Pago em 12/07/2031 · Dinheiro")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Desfazer pagamento" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Registrar pagamento" })).not.toBeInTheDocument();
    unmount();

    renderSection(paid, "admin");
    expect(screen.getByRole("button", { name: "Desfazer pagamento" })).toBeInTheDocument();
  });

  it("a devolver: as duas ações", () => {
    renderSection(charge("cancelled", [payment()]));
    expect(screen.getByText("A devolver")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Marcar como devolvido" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Usar em outro atendimento" })).toBeInTheDocument();
  });

  it("a devolver: o admin também vê Desfazer pagamento; a recepção não", () => {
    const toRefund = charge("cancelled", [payment()]);
    const { unmount } = renderSection(toRefund, "reception", "cancelled");
    expect(screen.queryByRole("button", { name: "Desfazer pagamento" })).not.toBeInTheDocument();
    unmount();
    renderSection(toRefund, "admin", "cancelled");
    expect(screen.getByRole("button", { name: "Desfazer pagamento" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Marcar como devolvido" })).toBeInTheDocument();
  });

  it("devolvido: 'Devolvido em ...' sem ações", () => {
    renderSection(charge("cancelled", [payment({ refundedOn: "2031-07-20" })]));
    expect(screen.getByText("Devolvido em 20/07/2031")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("valor que foi para outro atendimento: 'Usado em outro atendimento'", () => {
    renderSection(
      charge("cancelled", [payment(), payment({ id: TARGET, appointmentId: "outro", transferredFrom: PAYMENT })]),
    );
    expect(screen.getByText("Usado em outro atendimento")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("convênio: 'Convênio NOME', sem ações de pagamento nem situação (só Trocar forma)", () => {
    renderSection(charge("scheduled", [], insurance));
    expect(screen.getByText("Convênio Saúde Fictícia")).toBeInTheDocument();
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Trocar forma"]);
    expect(screen.queryByText("Pendente")).not.toBeInTheDocument();
  });

  it("atendimento sem linha de valor (antigo): nada é mostrado", () => {
    const { container } = renderSection({ appointmentId: APPOINTMENT, payer: null, situation: { kind: "none" }, history: [] });
    expect(container).toBeEmptyDOMElement();
  });

  it("histórico: desfeitos e valor vindo de outro atendimento", () => {
    renderSection(
      charge("done", [
        payment({ id: "u1", undoneAt: new Date("2031-07-13T15:00:00Z") }),
        payment({ id: "t1", transferredFrom: "origem", method: "pix" }),
      ]),
    );
    expect(screen.getByText(/Pagamento desfeito em 13\/07\/2031/)).toBeInTheDocument();
    expect(screen.getByText(/Valor vindo de outro atendimento/)).toBeInTheDocument();
  });

  it("nenhum texto usa travessão", () => {
    const { container } = renderSection(charge("cancelled", [payment()]), "admin");
    expect(container.textContent).not.toContain("\u2014");
  });
});

describe("ChargeSection: registrar pagamento", () => {
  it("forma em rádio sem nenhuma marcada, data padrão hoje; envia atendimento, forma e data", async () => {
    renderSection(charge("done"));
    fireEvent.click(screen.getByRole("button", { name: "Registrar pagamento" }));

    const radios = screen.getAllByRole("radio");
    expect(radios.map((r) => (r.closest("label") as HTMLElement).textContent)).toEqual([
      "Dinheiro",
      "PIX",
      "Cartão de débito",
      "Cartão de crédito",
    ]);
    expect(radios.every((r) => !(r as HTMLInputElement).checked)).toBe(true);
    expect(screen.getByLabelText("Data do pagamento")).toHaveValue(TODAY);

    fireEvent.click(screen.getByLabelText("PIX"));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar pagamento" }));
    await waitFor(() => expect(mocks.registerPaymentAction).toHaveBeenCalledTimes(1));
    const formData = mocks.registerPaymentAction.mock.calls[0]![1] as FormData;
    expect(Object.fromEntries(formData.entries())).toEqual({ appointmentId: APPOINTMENT, method: "pix", paidOn: TODAY });
  });

  it("uma recusa aparece em texto e mantém o que foi digitado", async () => {
    mocks.registerPaymentAction.mockResolvedValue({
      error: "Escolha a forma de pagamento.",
      values: { appointmentId: APPOINTMENT, method: "", paidOn: "2031-07-01" },
    });
    renderSection(charge("done"));
    fireEvent.click(screen.getByRole("button", { name: "Registrar pagamento" }));
    fireEvent.change(screen.getByLabelText("Data do pagamento"), { target: { value: "2031-07-01" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar pagamento" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Escolha a forma de pagamento.");
    expect(screen.getByLabelText("Data do pagamento")).toHaveValue("2031-07-01");
  });

  it("Voltar fecha o formulário sem enviar", () => {
    renderSection(charge("done"));
    fireEvent.click(screen.getByRole("button", { name: "Registrar pagamento" }));
    fireEvent.click(screen.getByRole("button", { name: "Voltar" }));
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    expect(mocks.registerPaymentAction).not.toHaveBeenCalled();
  });
});

describe("ChargeSection: desfazer", () => {
  it("pede confirmação com a frase fixa e envia o id do pagamento", async () => {
    renderSection(charge("done", [payment()]), "admin");
    fireEvent.click(screen.getByRole("button", { name: "Desfazer pagamento" }));
    expect(screen.getByText("O pagamento ficará no histórico como desfeito.")).toBeInTheDocument();
    expect(mocks.undoPaymentAction).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    await waitFor(() => expect(mocks.undoPaymentAction).toHaveBeenCalledTimes(1));
    const formData = mocks.undoPaymentAction.mock.calls[0]![1] as FormData;
    expect(Object.fromEntries(formData.entries())).toEqual({ paymentId: PAYMENT });
  });
});

describe("ChargeSection: desfazer um pagamento a devolver", () => {
  it("o admin confirma e a ação recebe o id do pagamento", async () => {
    renderSection(charge("cancelled", [payment()]), "admin", "cancelled");
    fireEvent.click(screen.getByRole("button", { name: "Desfazer pagamento" }));
    expect(screen.getByText("O pagamento ficará no histórico como desfeito.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    await waitFor(() => expect(mocks.undoPaymentAction).toHaveBeenCalledTimes(1));
    const formData = mocks.undoPaymentAction.mock.calls[0]![1] as FormData;
    expect(Object.fromEntries(formData.entries())).toEqual({ paymentId: PAYMENT });
  });

  it("o campo da data da devolução tem como mínimo o dia do pagamento", () => {
    renderSection(charge("cancelled", [payment({ paidOn: "2031-07-05" })]));
    fireEvent.click(screen.getByRole("button", { name: "Marcar como devolvido" }));
    expect(screen.getByLabelText("Data da devolução")).toHaveAttribute("min", "2031-07-05");
  });
});

describe("ChargeSection: devolver e usar em outro atendimento", () => {
  it("devolução: data padrão hoje; envia o pagamento e a data", async () => {
    renderSection(charge("cancelled", [payment()]));
    fireEvent.click(screen.getByRole("button", { name: "Marcar como devolvido" }));
    expect(screen.getByLabelText("Data da devolução")).toHaveValue(TODAY);
    fireEvent.click(screen.getByRole("button", { name: "Confirmar devolução" }));
    await waitFor(() => expect(mocks.refundPaymentAction).toHaveBeenCalledTimes(1));
    const formData = mocks.refundPaymentAction.mock.calls[0]![1] as FormData;
    expect(Object.fromEntries(formData.entries())).toEqual({ paymentId: PAYMENT, refundedOn: TODAY });
  });

  it("transferência: carrega os destinos, lista 'dd/mm hh:mm · serviço · profissional' e envia a escolha", async () => {
    mocks.transferTargetsAction.mockResolvedValue([
      {
        appointmentId: TARGET,
        patientName: "Paciente Fictício",
        professionalName: "Profissional Fictício",
        serviceName: "Sessão",
        status: "scheduled",
        startsAt: "2031-07-10T12:00:00.000Z", // 09:00 em Brasília
        endsAt: "2031-07-10T12:50:00.000Z",
        priceCents: 15000,
      },
    ]);
    renderSection(charge("cancelled", [payment()]));
    fireEvent.click(screen.getByRole("button", { name: "Usar em outro atendimento" }));

    expect(mocks.transferTargetsAction).toHaveBeenCalledWith(PAYMENT);
    const option = await screen.findByLabelText("10/07 09:00 · Sessão · Profissional Fictício");
    fireEvent.click(option);
    fireEvent.click(screen.getByRole("button", { name: "Usar neste atendimento" }));
    await waitFor(() => expect(mocks.transferPaymentAction).toHaveBeenCalledTimes(1));
    const formData = mocks.transferPaymentAction.mock.calls[0]![1] as FormData;
    expect(Object.fromEntries(formData.entries())).toEqual({ paymentId: PAYMENT, targetAppointmentId: TARGET });
  });

  it("sem destinos: a mensagem fixa e nenhum botão de enviar", async () => {
    mocks.transferTargetsAction.mockResolvedValue([]);
    renderSection(charge("cancelled", [payment()]));
    fireEvent.click(screen.getByRole("button", { name: "Usar em outro atendimento" }));
    expect(
      await screen.findByText("Nenhum atendimento do mesmo paciente com o mesmo valor e sem pagamento."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Usar neste atendimento" })).not.toBeInTheDocument();
  });

  it("falha ao carregar os destinos: mensagem em texto", async () => {
    mocks.transferTargetsAction.mockRejectedValue(new Error("x"));
    renderSection(charge("cancelled", [payment()]));
    fireEvent.click(screen.getByRole("button", { name: "Usar em outro atendimento" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Não foi possível carregar os atendimentos.");
  });
});

describe("ChargeSection: trocar forma", () => {
  it("com convênio no cadastro: mostra o destino e envia a troca", async () => {
    mocks.payerOptionsAction.mockResolvedValue({
      default: "insurance",
      particular: { priceCents: 15000 },
      insurance: { name: "Saúde Fictícia", priceCents: 9000 },
    });
    renderSection(charge("scheduled"));
    fireEvent.click(screen.getByRole("button", { name: "Trocar forma" }));
    expect(mocks.payerOptionsAction).toHaveBeenCalledWith("p", "s");
    expect(await screen.findByText(/Trocar para Convênio Saúde Fictícia/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Confirmar troca" }));
    await waitFor(() => expect(mocks.changePayerAction).toHaveBeenCalledTimes(1));
    const formData = mocks.changePayerAction.mock.calls[0]![1] as FormData;
    expect(Object.fromEntries(formData.entries())).toEqual({ appointmentId: APPOINTMENT, payer: "insurance" });
  });

  it("sem convênio no cadastro: avisa e não oferece a troca", async () => {
    mocks.payerOptionsAction.mockResolvedValue({ default: "particular", particular: { priceCents: 15000 }, insurance: null });
    renderSection(charge("scheduled"));
    fireEvent.click(screen.getByRole("button", { name: "Trocar forma" }));
    expect(await screen.findByText("O paciente não tem convênio ativo no cadastro.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Confirmar troca" })).not.toBeInTheDocument();
  });
});

describe("ChargeSection: trocar forma nos dois sentidos", () => {
  it("convênio em atendimento aberto: oferece trocar para particular e envia a troca", async () => {
    renderSection(charge("scheduled", [], insurance));
    fireEvent.click(screen.getByRole("button", { name: "Trocar forma" }));
    expect(mocks.payerOptionsAction).not.toHaveBeenCalled();
    expect(screen.getByText(/Trocar para Particular/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Confirmar troca" }));
    await waitFor(() => expect(mocks.changePayerAction).toHaveBeenCalledTimes(1));
    const formData = mocks.changePayerAction.mock.calls[0]![1] as FormData;
    expect(Object.fromEntries(formData.entries())).toEqual({ appointmentId: APPOINTMENT, payer: "particular" });
  });

  it("convênio para particular sem valor no catálogo: a recusa do servidor aparece em texto", async () => {
    mocks.changePayerAction.mockResolvedValue({
      error: "Este serviço não tem valor particular cadastrado. Peça ao administrador para cadastrar.",
    });
    renderSection(charge("scheduled", [], insurance), "admin");
    fireEvent.click(screen.getByRole("button", { name: "Trocar forma" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar troca" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Este serviço não tem valor particular cadastrado.");
  });

  it("confirmado também permite trocar (atendimento aberto)", () => {
    renderSection(charge("confirmed", [], insurance), "reception", "confirmed");
    expect(screen.getByRole("button", { name: "Trocar forma" })).toBeInTheDocument();
  });

  it.each(["cancelled", "no_show"] as const)("atendimento %s: nunca oferece trocar", (status) => {
    const { unmount } = renderSection(charge(status, [], insurance), "reception", status);
    expect(screen.queryByRole("button", { name: "Trocar forma" })).not.toBeInTheDocument();
    unmount();
    renderSection(charge(status, [], particular), "reception", status);
    expect(screen.queryByRole("button", { name: "Trocar forma" })).not.toBeInTheDocument();
  });

  it("pago: não oferece trocar", () => {
    renderSection(charge("done", [payment()]), "admin", "done");
    expect(screen.queryByRole("button", { name: "Trocar forma" })).not.toBeInTheDocument();
  });
});
