import "server-only";

import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, or, sql, type SQL } from "drizzle-orm";

import { isStaffRole, type ActorRole, type AppointmentStatus } from "@/lib/appointments/status";
import type { FinanceFilters } from "@/lib/billing/filters";
import type { PaymentMethod } from "@/lib/billing/methods";
import { receivedTotals } from "@/lib/billing/situation";
import { appointmentPayments, appointmentPrices, appointments, patients, professionals, services } from "@/server/db/schema";
import { withUser } from "@/server/db/with-user";

import { brasiliaDate, hasNoLiveDestination, hasNoLivePayment, LIST_LIMIT, reading } from "./shared";

/**
 * Listas da tela /financeiro (Pendentes, A devolver, Recebidos). Como em `queries.ts`: o profissional
 * recebe vazio SEM tocar no banco. Cada lista traz no máximo `LIST_LIMIT` linhas (a tela avisa quando
 * chega nele); os TOTAIS de Recebidos somam o período inteiro, não só as linhas mostradas.
 * "Pendentes" e "A devolver" sem período não têm corte. Paciente, profissional e serviço entram por
 * junção externa: o dinheiro não some da lista se um cadastro foi removido (o nome vem `null`/"—").
 */
export type FinanceReader = { userId: string };

type AppointmentLine = {
  appointmentId: string;
  patientId: string;
  patientName: string | null;
  professionalName: string;
  serviceName: string;
  status: AppointmentStatus;
  startsAt: Date;
  endsAt: Date;
};

export type PendingRow = AppointmentLine & {
  /** Valor particular a receber, em centavos. */
  priceCents: number;
  /** `true` = já realizado (a receber); `false` = ainda agendado (pago adiantado seria possível). */
  due: boolean;
};

export type RefundRow = AppointmentLine & {
  paymentId: string;
  amountCents: number;
  method: PaymentMethod;
  paidOn: string;
};

export type ReceivedRow = AppointmentLine & {
  paymentId: string;
  amountCents: number;
  method: PaymentMethod;
  paidOn: string;
  refundedOn: string | null;
  /** Veio de "usar em outro atendimento". */
  transferred: boolean;
};

const lineColumns = {
  appointmentId: appointments.id,
  patientId: appointments.patientId,
  patientName: patients.fullName,
  professionalName: professionals.fullName,
  serviceName: services.name,
  status: appointments.status,
  startsAt: appointments.startsAt,
  endsAt: appointments.endsAt,
};

type LineRow = Omit<AppointmentLine, "professionalName" | "serviceName" | "status"> & {
  professionalName: string | null;
  serviceName: string | null;
  status: string;
};

const toLine = (row: LineRow): AppointmentLine => ({
  appointmentId: row.appointmentId,
  patientId: row.patientId,
  patientName: row.patientName,
  professionalName: row.professionalName ?? "—",
  serviceName: row.serviceName ?? "—",
  status: row.status as AppointmentStatus,
  startsAt: row.startsAt,
  endsAt: row.endsAt,
});

/** Período pela data do ATENDIMENTO em Brasília e profissional opcional. */
function appointmentScope(filters: FinanceFilters): SQL[] {
  const conditions: SQL[] = [];
  if (filters.from) conditions.push(gte(brasiliaDate(appointments.startsAt), sql`${filters.from}::date`));
  if (filters.to) conditions.push(lte(brasiliaDate(appointments.startsAt), sql`${filters.to}::date`));
  if (filters.professionalId) conditions.push(eq(appointments.professionalId, filters.professionalId));
  return conditions;
}

/**
 * A receber: particular com valor maior que zero, agendado, confirmado ou realizado, SEM pagamento
 * aberto. Os realizados (`due`) vêm primeiro, do mais antigo ao mais novo, para nenhuma dívida antiga
 * ficar de fora do teto.
 */
export async function listPending(user: FinanceReader, role: ActorRole, filters: FinanceFilters): Promise<PendingRow[]> {
  if (!isStaffRole(role)) return [];
  return reading(() =>
    withUser(user, async (tx) => {
      const rows = await tx
        .select({ ...lineColumns, priceCents: appointmentPrices.priceCents })
        .from(appointments)
        .innerJoin(appointmentPrices, eq(appointmentPrices.appointmentId, appointments.id))
        .leftJoin(patients, eq(patients.id, appointments.patientId))
        .leftJoin(professionals, eq(professionals.id, appointments.professionalId))
        .leftJoin(services, eq(services.id, appointments.serviceId))
        .where(
          and(
            isNull(appointmentPrices.insuranceId),
            sql`${appointmentPrices.priceCents} > 0`,
            inArray(appointments.status, ["scheduled", "confirmed", "done"]),
            hasNoLivePayment(appointments.id),
            ...appointmentScope(filters),
          ),
        )
        .orderBy(sql`(${appointments.status} = 'done') desc`, asc(appointments.startsAt), asc(appointments.id))
        .limit(LIST_LIMIT);
      return rows.map((row) => ({ ...toLine(row), priceCents: row.priceCents ?? 0, due: row.status === "done" }));
    }),
  );
}

/** A devolver: pagamento aberto de atendimento cancelado ou com falta. Mais antigo primeiro. */
export async function listToRefund(user: FinanceReader, role: ActorRole, filters: FinanceFilters): Promise<RefundRow[]> {
  if (!isStaffRole(role)) return [];
  return reading(() =>
    withUser(user, async (tx) => {
      const rows = await tx
        .select({
          ...lineColumns,
          paymentId: appointmentPayments.id,
          amountCents: appointmentPayments.amountCents,
          method: appointmentPayments.method,
          paidOn: appointmentPayments.paidOn,
        })
        .from(appointmentPayments)
        .innerJoin(appointments, eq(appointments.id, appointmentPayments.appointmentId))
        .leftJoin(patients, eq(patients.id, appointments.patientId))
        .leftJoin(professionals, eq(professionals.id, appointments.professionalId))
        .leftJoin(services, eq(services.id, appointments.serviceId))
        .where(
          and(
            isNull(appointmentPayments.undoneAt),
            isNull(appointmentPayments.refundedAt),
            hasNoLiveDestination(appointmentPayments.id),
            inArray(appointments.status, ["cancelled", "no_show"]),
            ...appointmentScope(filters),
          ),
        )
        .orderBy(asc(appointments.startsAt), asc(appointmentPayments.id))
        .limit(LIST_LIMIT);
      return rows.map((row) => ({
        ...toLine(row),
        paymentId: row.paymentId,
        amountCents: row.amountCents,
        method: row.method as PaymentMethod,
        paidOn: row.paidOn,
      }));
    }),
  );
}

/**
 * Recebidos no período (regime de caixa): pagamentos NÃO desfeitos e SEM destino vivo (a origem de uma
 * transferência não conta: o dinheiro entra uma vez só, no destino, com a data original) cujo
 * recebimento OU devolução cai no período. Sem período, o corte some. O período aqui é a data do
 * PAGAMENTO (e da devolução), não a do atendimento.
 */
export async function listReceived(
  user: FinanceReader,
  role: ActorRole,
  filters: FinanceFilters,
): Promise<{ rows: ReceivedRow[]; totals: ReturnType<typeof receivedTotals> }> {
  const period = { from: filters.from ?? "0001-01-01", to: filters.to ?? "9999-12-31" };
  if (!isStaffRole(role)) return { rows: [], totals: receivedTotals([], period) };

  const inPeriod = or(
    and(gte(appointmentPayments.paidOn, period.from), lte(appointmentPayments.paidOn, period.to)),
    and(
      isNotNull(appointmentPayments.refundedOn),
      gte(appointmentPayments.refundedOn, period.from),
      lte(appointmentPayments.refundedOn, period.to),
    ),
  );
  const conditions = [
    isNull(appointmentPayments.undoneAt),
    hasNoLiveDestination(appointmentPayments.id),
    inPeriod,
    ...(filters.professionalId ? [eq(appointments.professionalId, filters.professionalId)] : []),
  ];

  return reading(() =>
    withUser(user, async (tx) => {
      const rows = await tx
        .select({
          ...lineColumns,
          paymentId: appointmentPayments.id,
          amountCents: appointmentPayments.amountCents,
          method: appointmentPayments.method,
          paidOn: appointmentPayments.paidOn,
          refundedOn: appointmentPayments.refundedOn,
          transferredFrom: appointmentPayments.transferredFrom,
        })
        .from(appointmentPayments)
        .innerJoin(appointments, eq(appointments.id, appointmentPayments.appointmentId))
        .leftJoin(patients, eq(patients.id, appointments.patientId))
        .leftJoin(professionals, eq(professionals.id, appointments.professionalId))
        .leftJoin(services, eq(services.id, appointments.serviceId))
        .where(and(...conditions))
        .orderBy(desc(appointmentPayments.paidOn), desc(appointmentPayments.createdAt), asc(appointmentPayments.id))
        .limit(LIST_LIMIT);

      // Os totais somam TUDO do período (sem junção de nomes, sem teto), não só as linhas mostradas.
      const money = await tx
        .select({
          amountCents: appointmentPayments.amountCents,
          method: appointmentPayments.method,
          paidOn: appointmentPayments.paidOn,
          refundedOn: appointmentPayments.refundedOn,
        })
        .from(appointmentPayments)
        .innerJoin(appointments, eq(appointments.id, appointmentPayments.appointmentId))
        .where(and(...conditions));

      return {
        rows: rows.map((row) => ({
          ...toLine(row),
          paymentId: row.paymentId,
          amountCents: row.amountCents,
          method: row.method as PaymentMethod,
          paidOn: row.paidOn,
          refundedOn: row.refundedOn,
          transferred: row.transferredFrom !== null,
        })),
        totals: receivedTotals(
          money.map((row) => ({ ...row, method: row.method as PaymentMethod, counts: true })),
          period,
        ),
      };
    }),
  );
}
