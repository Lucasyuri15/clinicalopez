import { describe, expect, it } from "vitest";

import {
  changePayerSchema,
  refundPaymentSchema,
  registerPaymentSchema,
  transferPaymentSchema,
  undoPaymentSchema,
} from "./schemas";

const TODAY = "2031-07-10";
const ID = "3f2c1b1e-5d7a-4c55-9d5e-1a2b3c4d5e6f";
const ID2 = "9a8b7c6d-1e2f-4a3b-8c4d-5e6f7a8b9c0d";

const messages = (result: { success: boolean; error?: { issues: { message: string }[] } }) =>
  result.error?.issues.map((i) => i.message) ?? [];

describe("registerPaymentSchema", () => {
  const schema = registerPaymentSchema(TODAY);
  const valid = { appointmentId: ID, method: "pix", paidOn: TODAY };

  it("aceita um pagamento válido (inclusive hoje)", () => {
    expect(schema.parse(valid)).toEqual(valid);
  });

  it("normaliza o id (caixa e espaços)", () => {
    expect(schema.parse({ ...valid, appointmentId: ` ${ID.toUpperCase()} ` }).appointmentId).toBe(ID);
  });

  it("recusa data futura", () => {
    const result = schema.safeParse({ ...valid, paidOn: "2031-07-11" });
    expect(result.success).toBe(false);
    expect(messages(result)).toEqual(["A data não pode ser no futuro."]);
  });

  it("recusa data inexistente sem repetir o valor", () => {
    const result = schema.safeParse({ ...valid, paidOn: "2031-02-30" });
    expect(result.success).toBe(false);
    expect(messages(result)).toEqual(["Data inválida."]);
    expect(JSON.stringify(result.error)).not.toContain("2031-02-30");
  });

  it("recusa data vazia", () => {
    expect(schema.safeParse({ ...valid, paidOn: "" }).success).toBe(false);
  });

  it("recusa método fora da lista sem repetir o valor", () => {
    const result = schema.safeParse({ ...valid, method: "boleto" });
    expect(result.success).toBe(false);
    expect(messages(result)).toEqual(["Escolha a forma de pagamento."]);
    expect(JSON.stringify(result.error)).not.toContain("boleto");
  });

  it("aceita os quatro métodos", () => {
    for (const method of ["cash", "pix", "debit_card", "credit_card"]) {
      expect(schema.safeParse({ ...valid, method }).success).toBe(true);
    }
  });

  it("recusa id inválido", () => {
    const result = schema.safeParse({ ...valid, appointmentId: "abc" });
    expect(result.success).toBe(false);
    expect(messages(result)).toEqual(["Atendimento inválido."]);
  });

  it("recusa campos ausentes", () => {
    expect(schema.safeParse({}).success).toBe(false);
  });
});

describe("refundPaymentSchema", () => {
  const schema = refundPaymentSchema(TODAY);

  it("aceita devolução hoje", () => {
    expect(schema.parse({ paymentId: ID, refundedOn: TODAY })).toEqual({ paymentId: ID, refundedOn: TODAY });
  });

  it("recusa data futura, inexistente e id inválido", () => {
    expect(messages(schema.safeParse({ paymentId: ID, refundedOn: "2031-07-11" }))).toEqual([
      "A data não pode ser no futuro.",
    ]);
    expect(schema.safeParse({ paymentId: ID, refundedOn: "2031-13-01" }).success).toBe(false);
    expect(messages(schema.safeParse({ paymentId: "x", refundedOn: TODAY }))).toEqual(["Pagamento inválido."]);
  });
});

describe("transferPaymentSchema", () => {
  it("aceita dois ids e recusa id inválido", () => {
    expect(transferPaymentSchema.parse({ paymentId: ID, targetAppointmentId: ID2 })).toEqual({
      paymentId: ID,
      targetAppointmentId: ID2,
    });
    expect(transferPaymentSchema.safeParse({ paymentId: ID, targetAppointmentId: "nope" }).success).toBe(false);
    expect(transferPaymentSchema.safeParse({ paymentId: "nope", targetAppointmentId: ID2 }).success).toBe(false);
  });
});

describe("undoPaymentSchema", () => {
  it("aceita um id e recusa inválido", () => {
    expect(undoPaymentSchema.parse({ paymentId: ID })).toEqual({ paymentId: ID });
    expect(undoPaymentSchema.safeParse({ paymentId: "" }).success).toBe(false);
  });
});

describe("changePayerSchema", () => {
  it("aceita particular e convênio", () => {
    expect(changePayerSchema.parse({ appointmentId: ID, payer: "particular" }).payer).toBe("particular");
    expect(changePayerSchema.parse({ appointmentId: ID, payer: "insurance" }).payer).toBe("insurance");
  });

  it("recusa pagador fora da lista e id inválido", () => {
    expect(messages(changePayerSchema.safeParse({ appointmentId: ID, payer: "default" }))).toEqual([
      "Escolha o pagador.",
    ]);
    expect(changePayerSchema.safeParse({ appointmentId: "x", payer: "particular" }).success).toBe(false);
  });
});
