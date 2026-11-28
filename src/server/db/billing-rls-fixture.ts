import { randomUUID } from "node:crypto";

import type { Tx } from "./client";
import { type AgendaSeed, at, seedAgenda } from "./appointments-rls-fixture";
import {
  appointmentPayments,
  appointmentPrices,
  appointments,
  insurances,
  patientPrivate,
  patients,
  servicePrices,
} from "./schema";

/**
 * Cenário dos testes de RLS e de gatilho da cobrança (`billing-rls.test.ts` e
 * `billing-rls-write.test.ts`), montado sobre `seedAgenda` (profissionais, serviço e pacientes). Só
 * dados FICTÍCIOS; só `*.test.ts` importam. Atendimentos do profissional A em JULHO de 2031 (dias
 * exclusivos da fase: 2031-07-07 a 2031-07-11), todos particulares a R$ 100,00, uma linha de
 * `appointment_prices` cada, exceto onde dito:
 *  apScheduled agendada · apConfirmed confirmada · apDone realizada · apCancelled CANCELADA (paciente 1) ·
 *  apNoShow FALTA (paciente 1) · apOtherPatient agendada (paciente 2) · apInsurance agendada com convênio
 *  (sem valor) · apZero agendada com valor R$ 0 · apTarget agendada, paciente 1 (destino das transferências).
 * O catálogo do serviço tem valor particular (`PARTICULAR_CATALOG_CENTS`) e do convênio ativo
 * (`INSURANCE_CATALOG_CENTS`); `patientWithInsurance` tem esse convênio no cadastro privado e
 * `apParticularOfInsured` é um atendimento particular dele (agendada). `insuranceInactive` é um
 * convênio inativo, sem paciente (os testes o ligam ao cadastro como dono quando precisam).
 * Pagamentos abertos, inseridos pelo dono (sem passar pelos gatilhos): `paymentPaid` em apDone e
 * `paymentToRefund` em apCancelled. Cada atendimento tem o seu horário (nada se sobrepõe).
 */
export type BillingSeed = AgendaSeed & {
  apScheduled: string;
  apConfirmed: string;
  apDone: string;
  apCancelled: string;
  apNoShow: string;
  apOtherPatient: string;
  apInsurance: string;
  apZero: string;
  apTarget: string;
  patientWithInsurance: string;
  insuranceActive: string;
  insuranceInactive: string;
  apParticularOfInsured: string;
  patient1: string;
  patient2: string;
  paymentPaid: string;
  paymentToRefund: string;
  allPayments: string[];
};

export const BILLING_DAY = "2031-07-07";
export const PRICE_CENTS = 10_000;
export const PARTICULAR_CATALOG_CENTS = 12_345;
export const INSURANCE_CATALOG_CENTS = 7_000;

export async function seedBilling(
  tx: Tx,
  ids: { admin: string; professional: string; professional2: string },
  label: string,
): Promise<BillingSeed> {
  const base = await seedAgenda(tx, ids, label);
  const [insurance] = await tx
    .insert(insurances)
    .values({ name: `[teste] Convênio ${label} ${randomUUID().slice(0, 8)}` })
    .returning({ id: insurances.id });

  const [inactiveInsurance] = await tx
    .insert(insurances)
    .values({ name: `[teste] Convênio inativo ${label} ${randomUUID().slice(0, 8)}`, active: false })
    .returning({ id: insurances.id });
  const [insured] = await tx
    .insert(patients)
    .values({ fullName: "[teste] Paciente Com Convenio", birthDate: "1980-04-04" })
    .returning({ id: patients.id });
  await tx.insert(patientPrivate).values({ patientId: insured!.id, noCpfReason: "[teste] sem CPF", insuranceId: insurance!.id });
  await tx.insert(servicePrices).values([
    { serviceId: base.serviceId, insuranceId: null, priceCents: PARTICULAR_CATALOG_CENTS },
    { serviceId: base.serviceId, insuranceId: insurance!.id, priceCents: INSURANCE_CATALOG_CENTS },
  ]);

  const common = {
    serviceId: base.serviceId,
    specialty: "physiotherapy" as const,
    professionalId: base.professionalA,
    createdBy: ids.admin,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
  };
  let hour = 8;
  const insertOne = async (values: Pick<typeof appointments.$inferInsert, "patientId" | "status" | "cancelReason">) => {
    const from = `${String(hour).padStart(2, "0")}:00`;
    const to = `${String(hour).padStart(2, "0")}:50`;
    hour += 1;
    const [row] = await tx
      .insert(appointments)
      .values({ ...common, ...values, startsAt: at(BILLING_DAY, from), endsAt: at(BILLING_DAY, to) })
      .returning({ id: appointments.id });
    return row!.id;
  };

  const apScheduled = await insertOne({ patientId: base.p1, status: "scheduled" });
  const apConfirmed = await insertOne({ patientId: base.p1, status: "confirmed" });
  const apDone = await insertOne({ patientId: base.p3, status: "done" });
  const apCancelled = await insertOne({ patientId: base.p1, status: "cancelled", cancelReason: "[teste] cancelado" });
  const apNoShow = await insertOne({ patientId: base.p1, status: "no_show" });
  const apOtherPatient = await insertOne({ patientId: base.p2, status: "scheduled" });
  const apInsurance = await insertOne({ patientId: base.p4, status: "scheduled" });
  const apZero = await insertOne({ patientId: base.p3, status: "scheduled" });
  const apTarget = await insertOne({ patientId: base.p1, status: "scheduled" });
  const apParticularOfInsured = await insertOne({ patientId: insured!.id, status: "scheduled" });

  const priced = (appointmentId: string, priceCents: number | null, insuranceId?: string) => ({
    appointmentId,
    priceCents,
    insuranceId: insuranceId ?? null,
    createdAt: common.createdAt,
  });
  await tx.insert(appointmentPrices).values([
    priced(apScheduled, PRICE_CENTS),
    priced(apConfirmed, PRICE_CENTS),
    priced(apDone, PRICE_CENTS),
    priced(apCancelled, PRICE_CENTS),
    priced(apNoShow, PRICE_CENTS),
    priced(apOtherPatient, PRICE_CENTS),
    priced(apInsurance, null, insurance!.id),
    priced(apZero, 0),
    priced(apTarget, PRICE_CENTS),
    priced(apParticularOfInsured, PRICE_CENTS),
  ]);

  const payment = (appointmentId: string) => ({
    appointmentId,
    amountCents: PRICE_CENTS,
    method: "pix",
    paidOn: "2026-11-01",
    createdBy: ids.admin,
  });
  const inserted = await tx
    .insert(appointmentPayments)
    .values([payment(apDone), payment(apCancelled)])
    .returning({ id: appointmentPayments.id, appointmentId: appointmentPayments.appointmentId });
  const paymentPaid = inserted.find((row) => row.appointmentId === apDone)!.id;
  const paymentToRefund = inserted.find((row) => row.appointmentId === apCancelled)!.id;

  return {
    ...base,
    apScheduled,
    apConfirmed,
    apDone,
    apCancelled,
    apNoShow,
    apOtherPatient,
    apInsurance,
    apZero,
    apTarget,
    patientWithInsurance: insured!.id,
    insuranceActive: insurance!.id,
    insuranceInactive: inactiveInsurance!.id,
    apParticularOfInsured,
    patient1: base.p1,
    patient2: base.p2,
    paymentPaid,
    paymentToRefund,
    allPayments: [paymentPaid, paymentToRefund],
  };
}
