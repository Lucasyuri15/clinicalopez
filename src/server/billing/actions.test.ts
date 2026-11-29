import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  registerPayment: vi.fn(),
  undoPayment: vi.fn(),
  refundPayment: vi.fn(),
  transferPayment: vi.fn(),
  changePayer: vi.fn(),
  listTransferTargets: vi.fn(),
  getPayerOptions: vi.fn(),
  revalidatePath: vi.fn(),
}));

class RedirectSignal extends Error {
  constructor(public readonly to: string) {
    super(`REDIRECT:${to}`);
  }
}

vi.mock("@/server/auth/session", () => ({ requireRole: mocks.requireRole }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("./mutations", () => ({
  registerPayment: mocks.registerPayment,
  undoPayment: mocks.undoPayment,
  refundPayment: mocks.refundPayment,
  transferPayment: mocks.transferPayment,
  changePayer: mocks.changePayer,
}));
vi.mock("./queries", () => ({
  listTransferTargets: mocks.listTransferTargets,
  getPayerOptions: mocks.getPayerOptions,
}));

import { BILLING_MESSAGES } from "./messages";
import {
  changePayerAction,
  payerOptionsAction,
  refundPaymentAction,
  registerPaymentAction,
  transferPaymentAction,
  transferTargetsAction,
  undoPaymentAction,
} from "./actions";

const ADMIN = { userId: "11111111-1111-4111-8111-111111111111", role: "admin", fullName: "Admin Ficticio" };
const RECEPTION = { userId: "22222222-2222-4222-8222-222222222222", role: "reception", fullName: "Recepcao Ficticia" };
const APPT = "6f1c1b5e-8a3f-4a0e-9d57-2f6c5f0b7a11";
const OTHER_APPT = "7f1c1b5e-8a3f-4a0e-9d57-2f6c5f0b7a22";
const PAYMENT = "8f1c1b5e-8a3f-4a0e-9d57-2f6c5f0b7a33";
const OTHER_USER = "99999999-9999-4999-8999-999999999999";

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.append(key, value);
  return data;
};

const registerForm = (over: Record<string, string> = {}) =>
  form({ appointmentId: APPT, method: "pix", paidOn: "2020-01-15", ...over });
const refundForm = (over: Record<string, string> = {}) =>
  form({ paymentId: PAYMENT, refundedOn: "2020-01-15", ...over });
const transferForm = (over: Record<string, string> = {}) =>
  form({ paymentId: PAYMENT, targetAppointmentId: OTHER_APPT, ...over });
const undoForm = (over: Record<string, string> = {}) => form({ paymentId: PAYMENT, ...over });
const payerForm = (over: Record<string, string> = {}) => form({ appointmentId: APPT, payer: "insurance", ...over });

const REVALIDATE = [["/agenda"], ["/financeiro"]];

beforeEach(() => {
  vi.resetAllMocks();
  mocks.requireRole.mockResolvedValue(RECEPTION);
  for (const name of ["registerPayment", "undoPayment", "refundPayment", "transferPayment", "changePayer"] as const) {
    mocks[name].mockResolvedValue({ ok: true, id: "x1" });
  }
});

const denyAll = () =>
  mocks.requireRole.mockImplementation(async () => {
    throw new RedirectSignal("/dashboard?acesso=negado");
  });

const ACTIONS = [
  { name: "registerPaymentAction", run: () => registerPaymentAction(undefined, registerForm()), mutation: "registerPayment" },
  { name: "refundPaymentAction", run: () => refundPaymentAction(undefined, refundForm()), mutation: "refundPayment" },
  { name: "transferPaymentAction", run: () => transferPaymentAction(undefined, transferForm()), mutation: "transferPayment" },
  { name: "changePayerAction", run: () => changePayerAction(undefined, payerForm()), mutation: "changePayer" },
] as const;

describe.each(ACTIONS)("$name", ({ run, mutation }) => {
  it("exige admin ou recepção ANTES de tudo; recusado, não grava nem revalida", async () => {
    denyAll();
    await expect(run()).rejects.toBeInstanceOf(RedirectSignal);
    expect(mocks.requireRole).toHaveBeenCalledWith("admin", "reception");
    expect(mocks.requireRole.mock.calls.flat()).not.toContain("professional");
    expect(mocks[mutation]).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("sucesso grava com o usuário da SESSÃO e revalida a agenda e o financeiro", async () => {
    expect(await run()).toEqual({ success: true });
    expect(mocks[mutation]).toHaveBeenCalledTimes(1);
    expect(mocks[mutation].mock.calls[0]![0]).toEqual({ userId: RECEPTION.userId });
    expect(mocks.revalidatePath.mock.calls).toEqual(REVALIDATE);
  });

  it("recusa do banco vira mensagem fixa, devolve o digitado e não revalida", async () => {
    mocks[mutation].mockResolvedValue({ ok: false, reason: "changed" });
    const result = await run();
    expect(result).toMatchObject({ error: BILLING_MESSAGES.changed });
    expect((result as { values?: Record<string, string> }).values).toBeDefined();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});

describe("undoPaymentAction", () => {
  it("só o admin: pede requireRole('admin') antes de qualquer coisa", async () => {
    denyAll();
    await expect(undoPaymentAction(undefined, undoForm())).rejects.toBeInstanceOf(RedirectSignal);
    expect(mocks.requireRole).toHaveBeenCalledWith("admin");
    expect(mocks.undoPayment).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("a recepção é barrada antes da mutation (nenhuma gravação)", async () => {
    mocks.requireRole.mockImplementation(async (...roles: string[]) => {
      if (!roles.includes("reception")) throw new RedirectSignal("/dashboard?acesso=negado");
      return RECEPTION;
    });
    await expect(undoPaymentAction(undefined, undoForm())).rejects.toBeInstanceOf(RedirectSignal);
    expect(mocks.undoPayment).not.toHaveBeenCalled();
  });

  it("o admin desfaz com o usuário da sessão e revalida", async () => {
    mocks.requireRole.mockResolvedValue(ADMIN);
    const data = undoForm();
    data.append("userId", OTHER_USER);
    expect(await undoPaymentAction(undefined, data)).toEqual({ success: true });
    expect(mocks.undoPayment).toHaveBeenCalledWith({ userId: ADMIN.userId }, { paymentId: PAYMENT });
    expect(mocks.revalidatePath.mock.calls).toEqual(REVALIDATE);
  });

  it("'replaced' e 'not-allowed' têm mensagem própria", async () => {
    mocks.requireRole.mockResolvedValue(ADMIN);
    mocks.undoPayment.mockResolvedValue({ ok: false, reason: "replaced" });
    expect(await undoPaymentAction(undefined, undoForm())).toMatchObject({ error: BILLING_MESSAGES.replaced });
    expect(BILLING_MESSAGES.replaced).toBe(
      "O atendimento de origem já tem outro pagamento ou mudou de forma ou valor. Resolva aquele atendimento primeiro.",
    );
  });

  it("'refund-before-payment' tem mensagem própria na devolução", async () => {
    mocks.requireRole.mockResolvedValue(RECEPTION);
    mocks.refundPayment.mockResolvedValue({ ok: false, reason: "refund-before-payment" });
    expect(await refundPaymentAction(undefined, refundForm())).toMatchObject({
      error: "A data da devolução não pode ser anterior à do pagamento.",
    });
  });
});

describe("validação de entrada", () => {
  it("id inválido: mensagem fixa, devolve o digitado, nenhuma gravação", async () => {
    const result = await registerPaymentAction(undefined, registerForm({ appointmentId: "nao-e-uuid" }));
    expect(result).toMatchObject({ error: "Atendimento inválido.", values: { appointmentId: "nao-e-uuid", method: "pix" } });
    expect(mocks.registerPayment).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("forma de pagamento inválida e data futura são recusadas sem gravar", async () => {
    expect(await registerPaymentAction(undefined, registerForm({ method: "boleto" }))).toMatchObject({
      error: "Escolha a forma de pagamento.",
    });
    expect(await registerPaymentAction(undefined, registerForm({ paidOn: "2999-01-01" }))).toMatchObject({
      error: "A data não pode ser no futuro.",
    });
    expect(await refundPaymentAction(undefined, refundForm({ refundedOn: "" }))).toMatchObject({
      error: "Informe a data.",
    });
    expect(await changePayerAction(undefined, payerForm({ payer: "default" }))).toMatchObject({
      error: "Escolha o pagador.",
    });
    expect(mocks.registerPayment).not.toHaveBeenCalled();
    expect(mocks.refundPayment).not.toHaveBeenCalled();
    expect(mocks.changePayer).not.toHaveBeenCalled();
  });

  it("repassa a mutation só os campos validados (nenhum campo extra do formulário)", async () => {
    const data = registerForm();
    data.append("createdBy", OTHER_USER);
    data.append("amountCents", "1");
    await registerPaymentAction(undefined, data);
    expect(mocks.registerPayment.mock.calls[0]![1]).toEqual({ appointmentId: APPT, method: "pix", paidOn: "2020-01-15" });
    await transferPaymentAction(undefined, transferForm());
    expect(mocks.transferPayment.mock.calls[0]![1]).toEqual({ paymentId: PAYMENT, targetAppointmentId: OTHER_APPT });
  });
});

describe("leituras das gavetas", () => {
  it("transferTargetsAction: exige a equipe, valida o id e devolve datas em texto", async () => {
    mocks.listTransferTargets.mockResolvedValue([
      {
        appointmentId: OTHER_APPT,
        patientName: "Paciente Ficticio",
        professionalName: "Ana",
        serviceName: "Sessao",
        status: "scheduled",
        startsAt: new Date("2031-07-08T12:00:00Z"),
        endsAt: new Date("2031-07-08T12:50:00Z"),
        priceCents: 15000,
      },
    ]);
    const result = await transferTargetsAction(PAYMENT);
    expect(mocks.requireRole).toHaveBeenCalledWith("admin", "reception");
    expect(mocks.listTransferTargets).toHaveBeenCalledWith({ userId: RECEPTION.userId }, "reception", PAYMENT);
    expect(result).toEqual([
      expect.objectContaining({ appointmentId: OTHER_APPT, startsAt: "2031-07-08T12:00:00.000Z", priceCents: 15000 }),
    ]);

    mocks.listTransferTargets.mockClear();
    expect(await transferTargetsAction("nao-e-uuid")).toBeNull();
    expect(mocks.listTransferTargets).not.toHaveBeenCalled();
  });

  it("transferTargetsAction recusado pelo papel não consulta nada", async () => {
    denyAll();
    await expect(transferTargetsAction(PAYMENT)).rejects.toBeInstanceOf(RedirectSignal);
    expect(mocks.listTransferTargets).not.toHaveBeenCalled();
  });

  it("payerOptionsAction: exige a equipe, valida os dois ids e devolve as opções", async () => {
    const options = { default: "particular", particular: { priceCents: 15000 }, insurance: null };
    mocks.getPayerOptions.mockResolvedValue(options);
    expect(await payerOptionsAction(APPT, OTHER_APPT)).toEqual(options);
    expect(mocks.requireRole).toHaveBeenCalledWith("admin", "reception");
    expect(mocks.getPayerOptions).toHaveBeenCalledWith({ userId: RECEPTION.userId }, "reception", {
      patientId: APPT,
      serviceId: OTHER_APPT,
    });

    mocks.getPayerOptions.mockClear();
    expect(await payerOptionsAction("x", OTHER_APPT)).toBeNull();
    expect(mocks.getPayerOptions).not.toHaveBeenCalled();
  });

  it("payerOptionsAction recusado pelo papel não consulta nada", async () => {
    denyAll();
    await expect(payerOptionsAction(APPT, OTHER_APPT)).rejects.toBeInstanceOf(RedirectSignal);
    expect(mocks.getPayerOptions).not.toHaveBeenCalled();
  });
});
