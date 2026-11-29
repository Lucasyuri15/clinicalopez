import { z } from "zod";

import { isRealDate } from "@/lib/datetime";

import { PAYMENT_METHODS, type PaymentMethod } from "./methods";

/**
 * Validação das gravações da cobrança. Mensagens fixas em pt-BR: nenhuma repete o que foi enviado.
 * `today` (Brasília, `todayBR()`) é injetado para o teste não depender do relógio. Quem registrou e
 * quando NÃO vêm do formulário: o banco grava `auth.uid()` e `now()`.
 */
const id = (message: string) =>
  z
    .string({ error: message })
    .trim()
    .toLowerCase()
    .pipe(z.guid({ error: message }));

/** Data real de calendário, não futura. */
const pastDate = (today: string) =>
  z
    .string({ error: "Informe a data." })
    .trim()
    .transform((value, ctx) => {
      const fail = (message: string) => {
        ctx.addIssue({ code: "custom", message });
        return z.NEVER;
      };
      if (value === "") return fail("Informe a data.");
      if (!isRealDate(value)) return fail("Data inválida.");
      if (value > today) return fail("A data não pode ser no futuro.");
      return value;
    });

const method = z
  .string({ error: "Escolha a forma de pagamento." })
  .trim()
  .refine((value): value is PaymentMethod => (PAYMENT_METHODS as readonly string[]).includes(value), {
    error: "Escolha a forma de pagamento.",
  });

export const registerPaymentSchema = (today: string) =>
  z.object({
    appointmentId: id("Atendimento inválido."),
    method,
    paidOn: pastDate(today),
  });

export const refundPaymentSchema = (today: string) =>
  z.object({
    paymentId: id("Pagamento inválido."),
    refundedOn: pastDate(today),
  });

export const transferPaymentSchema = z.object({
  paymentId: id("Pagamento inválido."),
  targetAppointmentId: id("Atendimento inválido."),
});

export const undoPaymentSchema = z.object({
  paymentId: id("Pagamento inválido."),
});

export const changePayerSchema = z.object({
  appointmentId: id("Atendimento inválido."),
  payer: z.enum(["particular", "insurance"], { error: "Escolha o pagador." }),
});

export type RegisterPaymentInput = z.output<ReturnType<typeof registerPaymentSchema>>;
export type RefundPaymentInput = z.output<ReturnType<typeof refundPaymentSchema>>;
export type TransferPaymentInput = z.output<typeof transferPaymentSchema>;
export type UndoPaymentInput = z.output<typeof undoPaymentSchema>;
export type ChangePayerInput = z.output<typeof changePayerSchema>;
