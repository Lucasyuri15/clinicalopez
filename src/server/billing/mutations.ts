import "server-only";

import { and, eq, isNull, sql } from "drizzle-orm";

import { livePayment } from "@/lib/billing/situation";
import type { PaymentMethod } from "@/lib/billing/methods";
import { activeInsuranceOf } from "@/server/appointments/mutations";
import { pgConstraintName, pgErrorCode, withoutQueryDetails } from "@/server/db/pg-error";
import { appointmentPayments, appointmentPrices, appointments, servicePrices } from "@/server/db/schema";
import { withUser, type Tx } from "@/server/db/with-user";

import { loadPayment, loadPayments } from "./shared";

/**
 * Gravações da cobrança (Fase 5A), sempre por `withUser`: uma transação por pedido, com a pré-checagem no
 * app (para dar a razão certa) e o BANCO como barreira (gatilhos de `appointment_payments` e de
 * `appointment_prices`: valor, quem e quando vêm do banco, nunca do cliente). O resultado é um VALOR: o
 * erro do banco nunca sobe para a tela. Admin e recepção registram, devolvem, transferem e trocam a forma;
 * desfazer é só do admin (a ação confere o papel e o gatilho recusa a recepção).
 *
 *  - `not-found`: pagamento, atendimento ou destino não existe ou a RLS o esconde;
 *  - `changed`: o estado já não é o que a tela mostrou (cancelado, pago, devolvido, convênio...);
 *  - `already-paid`: o atendimento já tem pagamento valendo;
 *  - `not-allowed`: o papel não pode a operação; `invalid-target`: destino de transferência inválido;
 *  - `no-price`: particular sem valor cadastrado no catálogo; `replaced`: desfazer a transferência
 *    reabriria a origem ao lado de um pagamento mais novo, ou num atendimento que já não é particular ou
 *    já não tem o valor do pagamento (resolva o atendimento de origem antes);
 *  - `refund-before-payment`: a data da devolução é anterior à do pagamento;
 *  - `denied`: o banco recusou por outro motivo; `busy`: deadlock/serialização, é só tentar de novo.
 */
export type BillingFailure =
  | "not-found"
  | "changed"
  | "already-paid"
  | "not-allowed"
  | "invalid-target"
  | "no-price"
  | "replaced"
  | "refund-before-payment"
  | "denied"
  | "busy";

export type BillingResult = { ok: true; id: string } | { ok: false; reason: BillingFailure };

export type BillingUser = { userId: string };

/** Lançada dentro da transação para DESFAZÊ-LA e devolver uma razão já conhecida. */
class Abort extends Error {
  constructor(readonly reason: BillingFailure) {
    super(reason);
  }
}

/** O que cada SQLSTATE significa naquela operação. */
type Meaning = { check: BillingFailure; unique?: BillingFailure | ((constraint: string | undefined) => BillingFailure) };

function toFailure(error: unknown, meaning: Meaning): { ok: false; reason: BillingFailure } {
  if (error instanceof Abort) return { ok: false, reason: error.reason };
  switch (pgErrorCode(error)) {
    case "42501":
      return { ok: false, reason: "not-allowed" };
    case "23514":
      return { ok: false, reason: meaning.check };
    case "23505": {
      const unique = meaning.unique ?? "changed";
      return { ok: false, reason: typeof unique === "function" ? unique(pgConstraintName(error)) : unique };
    }
    case "23503": // chave estrangeira
    case "22P02": // texto inválido para o tipo
    case "22007": // data inválida
      return { ok: false, reason: "denied" };
    case "40P01": // deadlock (há um raro, por desenho, entre desfazer e transferir)
    case "40001": // falha de serialização
    case "55P03": // lock_timeout: a linha ficou presa por outra transação
      return { ok: false, reason: "busy" };
    default:
      // Erro inesperado (conexão...): não engolir, mas SEM a consulta e os parâmetros no log.
      throw withoutQueryDetails(error);
  }
}

/** Executa o pedido; um `busy` é refeito UMA vez (a transação inteira não tem efeito externo). */
async function guarded(run: () => Promise<BillingResult>, meaning: Meaning): Promise<BillingResult> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      const failure = toFailure(error, meaning);
      if (failure.reason === "busy" && attempt < 1) continue;
      return failure;
    }
  }
}

const CLOSED = ["cancelled", "no_show"] as const;
const CHARGEABLE = ["scheduled", "confirmed", "done"] as const;
const isClosed = (status: string) => (CLOSED as readonly string[]).includes(status);
const isChargeable = (status: string) => (CHARGEABLE as readonly string[]).includes(status);

/** O atendimento com o valor copiado (o valor é `null` quando não há linha de valor: atendimento antigo). */
async function loadAppointment(tx: Tx, id: string) {
  const [row] = await tx
    .select({
      id: appointments.id,
      status: appointments.status,
      patientId: appointments.patientId,
      serviceId: appointments.serviceId,
      hasPrice: sql<boolean>`${appointmentPrices.appointmentId} is not null`,
      insuranceId: appointmentPrices.insuranceId,
      priceCents: appointmentPrices.priceCents,
    })
    .from(appointments)
    .leftJoin(appointmentPrices, eq(appointmentPrices.appointmentId, appointments.id))
    .where(eq(appointments.id, id));
  return row ?? null;
}

/** Particular com valor maior que zero: o único que se cobra. */
const chargeable = (row: { hasPrice: boolean; insuranceId: string | null; priceCents: number | null }) =>
  row.hasPrice && row.insuranceId === null && row.priceCents !== null && row.priceCents > 0;

/**
 * Registra o pagamento de um atendimento particular. O valor é o COPIADO do atendimento (o gatilho o
 * impõe; o enviado aqui só satisfaz o CHECK). Já pago: `already-paid`; cancelado, com falta, convênio ou
 * sem valor: `changed`.
 */
export function registerPayment(
  user: BillingUser,
  input: { appointmentId: string; method: PaymentMethod; paidOn: string },
): Promise<BillingResult> {
  return guarded(
    () =>
      withUser(user, async (tx): Promise<BillingResult> => {
        const appointment = await loadAppointment(tx, input.appointmentId);
        if (!appointment) throw new Abort("not-found");
        if (!isChargeable(appointment.status) || !chargeable(appointment)) throw new Abort("changed");
        const history = await loadPayments(tx, [input.appointmentId]);
        if (livePayment(history, input.appointmentId)) throw new Abort("already-paid");

        const [row] = await tx
          .insert(appointmentPayments)
          .values({
            appointmentId: input.appointmentId,
            amountCents: appointment.priceCents!,
            method: input.method,
            paidOn: input.paidOn,
          })
          .returning({ id: appointmentPayments.id });
        if (!row) throw new Abort("denied");
        return { ok: true, id: row.id };
      }),
    { check: "changed", unique: "already-paid" },
  );
}

/**
 * Desfaz um pagamento lançado por engano (só o admin: o gatilho recusa a recepção com `not-allowed`).
 * Desfazer o DESTINO de uma transferência reabre a origem ("a devolver"); se a origem já recebeu um
 * pagamento mais novo, ou deixou de ser particular ou de ter o valor do pagamento, o banco recusa e a
 * razão é `replaced`.
 */
export function undoPayment(user: BillingUser, input: { paymentId: string }): Promise<BillingResult> {
  return guarded(
    () =>
      withUser(user, async (tx): Promise<BillingResult> => {
        const payment = await loadPayment(tx, input.paymentId);
        if (!payment) throw new Abort("not-found");
        if (payment.undoneAt !== null || payment.refundedOn !== null) throw new Abort("changed");
        const history = await loadPayments(tx, [payment.appointmentId]);
        if (history.some((p) => p.undoneAt === null && p.transferredFrom === payment.id)) throw new Abort("changed");

        const rows = await tx
          .update(appointmentPayments)
          .set({ undoneAt: sql`now()`, undoneBy: user.userId })
          .where(
            and(
              eq(appointmentPayments.id, input.paymentId),
              isNull(appointmentPayments.undoneAt),
              isNull(appointmentPayments.refundedAt),
            ),
          )
          .returning({ id: appointmentPayments.id });
        if (!rows[0]) throw new Abort("changed");
        return { ok: true, id: rows[0].id };
      }),
    { check: "changed", unique: "replaced" },
  );
}

/** Marca o dinheiro como devolvido ao paciente (só pagamento "a devolver": atendimento cancelado ou com falta). */
export function refundPayment(user: BillingUser, input: { paymentId: string; refundedOn: string }): Promise<BillingResult> {
  return guarded(
    () =>
      withUser(user, async (tx): Promise<BillingResult> => {
        const payment = await loadPayment(tx, input.paymentId);
        if (!payment) throw new Abort("not-found");
        const history = await loadPayments(tx, [payment.appointmentId]);
        if (livePayment(history, payment.appointmentId)?.id !== payment.id) throw new Abort("changed");
        const appointment = await loadAppointment(tx, payment.appointmentId);
        if (!appointment || !isClosed(appointment.status)) throw new Abort("changed");
        // O pagamento encerrado não muda mais: uma devolução datada antes dele não teria correção.
        if (input.refundedOn < payment.paidOn) throw new Abort("refund-before-payment");

        const rows = await tx
          .update(appointmentPayments)
          .set({ refundedOn: input.refundedOn, refundedAt: sql`now()`, refundedBy: user.userId })
          .where(
            and(
              eq(appointmentPayments.id, input.paymentId),
              isNull(appointmentPayments.undoneAt),
              isNull(appointmentPayments.refundedAt),
            ),
          )
          .returning({ id: appointmentPayments.id });
        if (!rows[0]) throw new Abort("changed");
        return { ok: true, id: rows[0].id };
      }),
    { check: "changed" },
  );
}

/**
 * Usa um pagamento "a devolver" em outro atendimento: insere o pagamento do destino ligado à origem
 * (forma, data e valor vêm da origem, impostos pelo gatilho). O destino é do MESMO paciente, particular,
 * vivo (agendado, confirmado ou realizado), sem pagamento valendo e do mesmo valor; senão `invalid-target`.
 */
export function transferPayment(
  user: BillingUser,
  input: { paymentId: string; targetAppointmentId: string },
): Promise<BillingResult> {
  return guarded(
    () =>
      withUser(user, async (tx): Promise<BillingResult> => {
        const origin = await loadPayment(tx, input.paymentId);
        if (!origin) throw new Abort("not-found");
        const originHistory = await loadPayments(tx, [origin.appointmentId]);
        if (livePayment(originHistory, origin.appointmentId)?.id !== origin.id) throw new Abort("changed");
        const originAppointment = await loadAppointment(tx, origin.appointmentId);
        if (!originAppointment || !isClosed(originAppointment.status)) throw new Abort("changed");

        const target = await loadAppointment(tx, input.targetAppointmentId);
        if (!target) throw new Abort("not-found");
        if (
          target.id === originAppointment.id ||
          target.patientId !== originAppointment.patientId ||
          !isChargeable(target.status) ||
          !chargeable(target) ||
          target.priceCents !== origin.amountCents
        ) {
          throw new Abort("invalid-target");
        }
        const targetHistory = await loadPayments(tx, [target.id]);
        if (livePayment(targetHistory, target.id)) throw new Abort("invalid-target");

        const [row] = await tx
          .insert(appointmentPayments)
          .values({
            appointmentId: target.id,
            amountCents: origin.amountCents,
            method: origin.method,
            paidOn: origin.paidOn,
            transferredFrom: origin.id,
          })
          .returning({ id: appointmentPayments.id });
        if (!row) throw new Abort("denied");
        return { ok: true, id: row.id };
      }),
    {
      check: "changed",
      // O índice único da origem: outro pedido levou o mesmo pagamento primeiro. Outro 23505: o destino foi pago.
      unique: (constraint) => (constraint === "appointment_payments_transfer_uq" ? "changed" : "already-paid"),
    },
  );
}

/**
 * Troca quem paga o atendimento (particular <-> convênio do paciente). O gatilho recalcula o valor pelo
 * catálogo e recusa atendimento fechado, com pagamento valendo ou já nesse pagador; o app confere antes
 * para a razão certa.
 */
export function changePayer(
  user: BillingUser,
  input: { appointmentId: string; payer: "particular" | "insurance" },
): Promise<BillingResult> {
  return guarded(
    () =>
      withUser(user, async (tx): Promise<BillingResult> => {
        const appointment = await loadAppointment(tx, input.appointmentId);
        if (!appointment?.hasPrice) throw new Abort("not-found");
        if (isClosed(appointment.status)) throw new Abort("changed");
        const history = await loadPayments(tx, [input.appointmentId]);
        if (livePayment(history, input.appointmentId)) throw new Abort("changed");

        let insuranceId: string | null = null;
        if (input.payer === "insurance") {
          const insurance = await activeInsuranceOf(tx, appointment.patientId);
          if (!insurance) throw new Abort("changed");
          insuranceId = insurance.id;
        }
        // Trocar para o pagador que o atendimento já tem só o reprecificaria pelo catálogo de hoje.
        if (insuranceId === appointment.insuranceId) throw new Abort("changed");
        const [catalog] = await tx
          .select({ priceCents: servicePrices.priceCents })
          .from(servicePrices)
          .where(
            and(
              eq(servicePrices.serviceId, appointment.serviceId),
              isNull(servicePrices.deletedAt),
              insuranceId === null ? isNull(servicePrices.insuranceId) : eq(servicePrices.insuranceId, insuranceId),
            ),
          );
        if (insuranceId === null && !catalog) throw new Abort("no-price");

        const rows = await tx
          .update(appointmentPrices)
          .set({ insuranceId, priceCents: catalog?.priceCents ?? null })
          .where(eq(appointmentPrices.appointmentId, input.appointmentId))
          .returning({ id: appointmentPrices.appointmentId });
        if (!rows[0]) throw new Abort("not-found");
        return { ok: true, id: rows[0].id };
      }),
    { check: "changed" },
  );
}
