"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import {
  changePayerSchema,
  refundPaymentSchema,
  registerPaymentSchema,
  transferPaymentSchema,
  undoPaymentSchema,
} from "@/lib/billing/schemas";
import { todayBR } from "@/lib/datetime";
import { requireRole } from "@/server/auth/session";
import type { CatalogFormState } from "@/server/catalog/actions";

import { BILLING_MESSAGES } from "./messages";
import { changePayer, refundPayment, registerPayment, transferPayment, undoPayment, type BillingResult } from "./mutations";
import { getPayerOptions, listTransferTargets, type PayerOptions } from "./queries";

/**
 * Server Actions da cobrança (Fase 5A). Regras:
 * - TODAS começam com `requireRole(...)`, antes de ler a entrada: admin e recepção registram, devolvem,
 *   transferem e trocam a forma; só o admin desfaz. O profissional nunca chega aqui. O `proxy` deixa
 *   passar o POST de uma ação: a proteção é daqui (`server-actions-guard.test.ts` confere).
 * - O usuário e o PAPEL vêm da SESSÃO, nunca do formulário; quem registrou e quando, e o valor, vêm do banco.
 * - Entrada validada com Zod (`src/lib/billing/schemas.ts`); mensagens fixas em pt-BR, nunca texto do banco.
 * - Em ERRO devolvem também os valores digitados (o React limpa o formulário depois de cada ação).
 * DADO SENSÍVEL: nada daqui é logado.
 */
export type BillingFormState = CatalogFormState;

const uuid = z.guid();

function text(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
}

function pick<const Names extends readonly string[]>(formData: FormData, names: Names): Record<Names[number], string> {
  return Object.fromEntries(names.map((name) => [name, text(formData, name)])) as Record<Names[number], string>;
}

function outcome(result: BillingResult, values: Record<string, string>): BillingFormState {
  if (!result.ok) return { error: BILLING_MESSAGES[result.reason], values };
  // O pagamento aparece na gaveta do atendimento e nas listas do Financeiro.
  revalidatePath("/agenda");
  revalidatePath("/financeiro");
  return { success: true };
}

export async function registerPaymentAction(_prevState: BillingFormState, formData: FormData): Promise<BillingFormState> {
  const staff = await requireRole("admin", "reception");
  const values = pick(formData, ["appointmentId", "method", "paidOn"] as const);
  const parsed = registerPaymentSchema(todayBR()).safeParse(values);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? BILLING_MESSAGES.generic, values };
  return outcome(await registerPayment({ userId: staff.userId }, parsed.data), values);
}

export async function undoPaymentAction(_prevState: BillingFormState, formData: FormData): Promise<BillingFormState> {
  const admin = await requireRole("admin");
  const values = pick(formData, ["paymentId"] as const);
  const parsed = undoPaymentSchema.safeParse(values);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? BILLING_MESSAGES.generic, values };
  return outcome(await undoPayment({ userId: admin.userId }, parsed.data), values);
}

export async function refundPaymentAction(_prevState: BillingFormState, formData: FormData): Promise<BillingFormState> {
  const staff = await requireRole("admin", "reception");
  const values = pick(formData, ["paymentId", "refundedOn"] as const);
  const parsed = refundPaymentSchema(todayBR()).safeParse(values);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? BILLING_MESSAGES.generic, values };
  return outcome(await refundPayment({ userId: staff.userId }, parsed.data), values);
}

export async function transferPaymentAction(_prevState: BillingFormState, formData: FormData): Promise<BillingFormState> {
  const staff = await requireRole("admin", "reception");
  const values = pick(formData, ["paymentId", "targetAppointmentId"] as const);
  const parsed = transferPaymentSchema.safeParse(values);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? BILLING_MESSAGES.generic, values };
  return outcome(await transferPayment({ userId: staff.userId }, parsed.data), values);
}

export async function changePayerAction(_prevState: BillingFormState, formData: FormData): Promise<BillingFormState> {
  const staff = await requireRole("admin", "reception");
  const values = pick(formData, ["appointmentId", "payer"] as const);
  const parsed = changePayerSchema.safeParse(values);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? BILLING_MESSAGES.generic, values };
  return outcome(await changePayer({ userId: staff.userId }, parsed.data), values);
}

/** Um destino possível da transferência, com as datas em TEXTO (instante UTC) e só o que a gaveta mostra. */
export type TransferTargetOption = {
  appointmentId: string;
  patientName: string | null;
  professionalName: string;
  serviceName: string;
  status: string;
  startsAt: string;
  endsAt: string;
  priceCents: number;
};

/** Leitura sob demanda da gaveta "Usar em outro atendimento". Id inválido: `null`. */
export async function transferTargetsAction(paymentId: string): Promise<TransferTargetOption[] | null> {
  const staff = await requireRole("admin", "reception");
  if (!uuid.safeParse(paymentId).success) return null;
  const targets = await listTransferTargets({ userId: staff.userId }, staff.role, paymentId);
  return targets.map((target) => ({
    appointmentId: target.appointmentId,
    patientName: target.patientName,
    professionalName: target.professionalName,
    serviceName: target.serviceName,
    status: target.status,
    startsAt: target.startsAt.toISOString(),
    endsAt: target.endsAt.toISOString(),
    priceCents: target.priceCents,
  }));
}

/** Leitura sob demanda das formas de atendimento (agendar e trocar a forma). Id inválido: `null`. */
export async function payerOptionsAction(patientId: string, serviceId: string): Promise<PayerOptions | null> {
  const staff = await requireRole("admin", "reception");
  if (!uuid.safeParse(patientId).success || !uuid.safeParse(serviceId).success) return null;
  return getPayerOptions({ userId: staff.userId }, staff.role, { patientId, serviceId });
}
