import "server-only";

import { and, asc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";

import { isStaffRole, type ActorRole, type AppointmentStatus } from "@/lib/appointments/status";
import type { Payer, PaymentRecord } from "@/lib/billing/methods";
import { chargeSituation, livePayment, type ChargeSituation } from "@/lib/billing/situation";
import { activeInsuranceOf } from "@/server/appointments/mutations";
import {
  appointmentPrices,
  appointments,
  insurances,
  patients,
  professionals,
  servicePrices,
  services,
} from "@/server/db/schema";
import { withUser } from "@/server/db/with-user";

import { hasNoLivePayment, LIST_LIMIT, loadPayment, loadPayments, reading } from "./shared";

/**
 * Consultas da cobrança por atendimento (gavetas da agenda e opções de pagador). TODAS devolvem
 * vazio/`null` SEM tocar no banco se o papel não for da equipe: o profissional nunca recebe valor,
 * pagador, pagamento nem a existência de uma cobrança (também não há política de RLS para ele). O
 * papel é um parâmetro obrigatório, como na agenda. As listas do Financeiro estão em
 * `finance-queries.ts`.
 * DADO SENSÍVEL: nada daqui é logado; a falha do banco sobe sem a consulta e os parâmetros.
 */
export type BillingReader = { userId: string };

export type Charge = {
  appointmentId: string;
  /** `null`: atendimento sem linha de valor (antigo): sem cobrança. */
  payer: Payer | null;
  situation: ChargeSituation;
  /** Os pagamentos DESTE atendimento (inclusive desfeitos e devolvidos), do mais antigo ao mais novo. */
  history: PaymentRecord[];
};

/** A cobrança de cada atendimento informado (os que a RLS esconde ou que não existem ficam de fora). */
export async function listCharges(
  user: BillingReader,
  role: ActorRole,
  appointmentIds: readonly string[],
): Promise<Record<string, Charge>> {
  if (!isStaffRole(role) || appointmentIds.length === 0) return {};
  const ids = [...new Set(appointmentIds)];
  return reading(() =>
    withUser(user, async (tx) => {
      const rows = await tx
        .select({
          id: appointments.id,
          status: appointments.status,
          hasPrice: sql<boolean>`${appointmentPrices.appointmentId} is not null`,
          insuranceId: appointmentPrices.insuranceId,
          insuranceName: insurances.name,
          priceCents: appointmentPrices.priceCents,
        })
        .from(appointments)
        .leftJoin(appointmentPrices, eq(appointmentPrices.appointmentId, appointments.id))
        .leftJoin(insurances, eq(insurances.id, appointmentPrices.insuranceId))
        .where(inArray(appointments.id, ids));
      const payments = await loadPayments(tx, ids);

      const result: Record<string, Charge> = {};
      for (const row of rows) {
        const payer: Payer | null = row.hasPrice
          ? { insuranceId: row.insuranceId, insuranceName: row.insuranceName, priceCents: row.priceCents }
          : null;
        result[row.id] = {
          appointmentId: row.id,
          payer,
          situation: chargeSituation({
            status: row.status as AppointmentStatus,
            payer,
            live: livePayment(payments, row.id),
          }),
          history: payments.filter((p) => p.appointmentId === row.id),
        };
      }
      return result;
    }),
  );
}

export type TargetRow = {
  appointmentId: string;
  patientName: string | null;
  professionalName: string;
  serviceName: string;
  status: AppointmentStatus;
  startsAt: Date;
  endsAt: Date;
  priceCents: number;
};

/**
 * Para onde o pagamento "a devolver" pode ir: atendimentos do MESMO paciente, particulares, do mesmo
 * valor, ainda sem pagamento valendo, futuros ou já realizados (nunca cancelados nem com falta). Vazio
 * se o pagamento não está mais "a devolver".
 */
export async function listTransferTargets(
  user: BillingReader,
  role: ActorRole,
  paymentId: string,
): Promise<TargetRow[]> {
  if (!isStaffRole(role)) return [];
  return reading(() =>
    withUser(user, async (tx) => {
      const origin = await loadPayment(tx, paymentId);
      if (!origin) return [];
      const history = await loadPayments(tx, [origin.appointmentId]);
      if (livePayment(history, origin.appointmentId)?.id !== origin.id) return [];
      const [originAppointment] = await tx
        .select({ patientId: appointments.patientId, status: appointments.status })
        .from(appointments)
        .where(eq(appointments.id, origin.appointmentId));
      if (!originAppointment || (originAppointment.status !== "cancelled" && originAppointment.status !== "no_show")) return [];

      const rows = await tx
        .select({
          appointmentId: appointments.id,
          patientName: patients.fullName,
          professionalName: professionals.fullName,
          serviceName: services.name,
          status: appointments.status,
          startsAt: appointments.startsAt,
          endsAt: appointments.endsAt,
          priceCents: appointmentPrices.priceCents,
        })
        .from(appointments)
        .innerJoin(appointmentPrices, eq(appointmentPrices.appointmentId, appointments.id))
        .leftJoin(patients, eq(patients.id, appointments.patientId))
        .leftJoin(professionals, eq(professionals.id, appointments.professionalId))
        .leftJoin(services, eq(services.id, appointments.serviceId))
        .where(
          and(
            eq(appointments.patientId, originAppointment.patientId),
            sql`${appointments.id} <> ${origin.appointmentId}`,
            inArray(appointments.status, ["scheduled", "confirmed", "done"]),
            or(eq(appointments.status, "done"), gt(appointments.startsAt, sql`now()`)),
            isNull(appointmentPrices.insuranceId),
            eq(appointmentPrices.priceCents, origin.amountCents),
            hasNoLivePayment(appointments.id),
          ),
        )
        .orderBy(asc(appointments.startsAt), asc(appointments.id))
        .limit(LIST_LIMIT);
      return rows.map((row) => ({
        ...row,
        professionalName: row.professionalName ?? "—",
        serviceName: row.serviceName ?? "—",
        status: row.status as AppointmentStatus,
        priceCents: origin.amountCents,
      }));
    }),
  );
}

export type PayerOptions = {
  /** O padrão da tela: o convênio ativo do cadastro do paciente, senão o particular (mesma regra do agendamento). */
  default: "particular" | "insurance";
  /** Valor particular no catálogo, em centavos; `null` = sem valor cadastrado (não dá para agendar como particular). */
  particular: { priceCents: number | null };
  /** O convênio ativo do paciente, com o valor dele para o serviço (`null` = sem valor); `null` = sem convênio. */
  insurance: { name: string; priceCents: number | null } | null;
};

/** As formas de atendimento que o paciente tem para o serviço, com o valor de cada uma. */
export async function getPayerOptions(
  user: BillingReader,
  role: ActorRole,
  input: { patientId: string; serviceId: string },
): Promise<PayerOptions | null> {
  if (!isStaffRole(role)) return null;
  return reading(() =>
    withUser(user, async (tx) => {
      const insurance = await activeInsuranceOf(tx, input.patientId);
      const prices = await tx
        .select({ insuranceId: servicePrices.insuranceId, priceCents: servicePrices.priceCents })
        .from(servicePrices)
        .where(and(eq(servicePrices.serviceId, input.serviceId), isNull(servicePrices.deletedAt)));
      const priceOf = (insuranceId: string | null) =>
        prices.find((row) => row.insuranceId === insuranceId)?.priceCents ?? null;
      return {
        default: insurance ? "insurance" : "particular",
        particular: { priceCents: priceOf(null) },
        insurance: insurance ? { name: insurance.name, priceCents: priceOf(insurance.id) } : null,
      } satisfies PayerOptions;
    }),
  );
}
