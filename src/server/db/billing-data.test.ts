import { randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseFinanceFilters } from "@/lib/billing/filters";
import { todayBR, zonedToUtc } from "@/lib/datetime";
import { cancelAppointment } from "@/server/appointments/mutations";
import {
  changePayer,
  refundPayment,
  registerPayment,
  transferPayment,
  undoPayment,
} from "@/server/billing/mutations";
import { listPending, listReceived, listToRefund } from "@/server/billing/finance-queries";
import { getPayerOptions, listCharges, listTransferTargets } from "@/server/billing/queries";

import { assertMigrationTarget } from "./migration-guard";

/**
 * Camada de dados da cobrança (Fase 5A) contra o Supabase DEV pelo caminho REAL do app (`DATABASE_URL` →
 * `app_backend` → `authenticated` sob RLS, via `withUser`). Só dados FICTÍCIOS (etiqueta
 * `[teste-cobranca xxxxxxxx]`), commitados pelo dono e apagados no fim. Os gatilhos e a RLS têm suítes
 * próprias; aqui se prova que o código chama o banco certo e traduz cada recusa na razão certa.
 * Dias exclusivos desta fase: julho de 2031 (07 a 11).
 */
const hasDb = Boolean(process.env.DIRECT_URL && process.env.DATABASE_URL);
const TAG = `[teste-cobranca ${randomUUID().slice(0, 8)}]`;
const D1 = "2031-07-07";
const D2 = "2031-07-08";
const D3 = "2031-07-09";
const at = (time: string, day: string) => zonedToUtc(day, time);
const today = todayBR();

describe.skipIf(!hasDb)("camada de dados da cobrança (integração, Supabase dev)", () => {
  let owner: ReturnType<typeof postgres>;
  const users = {
    admin: { userId: randomUUID() },
    reception: { userId: randomUUID() },
  };
  const ids = { pro: "", svc: "", svcNoPrice: "", insurance: "", p1: "", p2: "", p3: "" };

  beforeAll(async () => {
    assertMigrationTarget(process.env.DIRECT_URL ?? "", process.env.MIGRATION_PROJECT_REF);
    owner = postgres(process.env.DIRECT_URL ?? "", { prepare: false, max: 1 });
    try {
      for (const [key, { userId }] of Object.entries(users)) {
        await owner`insert into auth.users (id, aud, role, email)
          values (${userId}, 'authenticated', 'authenticated', ${`cobranca-${key}-${userId}@teste.invalid`})`;
      }
      await owner`insert into public.profiles (id, full_name, role) values
        (${users.admin.userId}, ${`${TAG} Admin`}, 'admin'),
        (${users.reception.userId}, ${`${TAG} Recepcao`}, 'reception')`;
      const [pro] = await owner`insert into public.professionals (full_name, specialty, profile_id, active)
        values (${`${TAG} Ana`}, 'physiotherapy', null, true) returning id`;
      ids.pro = pro!.id;
      const svcs = await owner`insert into public.services (name, specialty, duration_minutes) values
        (${`${TAG} Sessao`}, 'physiotherapy', 50), (${`${TAG} Sem valor`}, 'physiotherapy', 50) returning id`;
      [ids.svc, ids.svcNoPrice] = svcs.map((row) => row.id as string) as [string, string];
      await owner`insert into public.professional_services (professional_id, service_id, specialty) values
        (${ids.pro}, ${ids.svc}, 'physiotherapy'), (${ids.pro}, ${ids.svcNoPrice}, 'physiotherapy')`;
      const [ins] = await owner`insert into public.insurances (name) values (${`${TAG} Plano`}) returning id`;
      ids.insurance = ins!.id;
      await owner`insert into public.service_prices (service_id, insurance_id, price_cents) values
        (${ids.svc}, null, 15000), (${ids.svc}, ${ids.insurance}, 10000)`;
      const pats = await owner`insert into public.patients (full_name, birth_date) values
        (${`${TAG} Paciente 1`}, '1990-05-10'), (${`${TAG} Paciente 2`}, '1985-03-02'),
        (${`${TAG} Paciente 3`}, '2001-12-31') returning id`;
      [ids.p1, ids.p2, ids.p3] = pats.map((row) => row.id as string) as [string, string, string];
      await owner`insert into public.patient_private (patient_id, no_cpf_reason, insurance_id) values
        (${ids.p1}, '[teste] sem cpf', null), (${ids.p2}, '[teste] sem cpf', null),
        (${ids.p3}, '[teste] sem cpf', ${ids.insurance})`;
    } catch (error) {
      await cleanup();
      throw error;
    }
  });

  /** Apaga pagamentos, valores e atendimentos do teste (a FK de transferência é RESTRICT: solta primeiro). */
  async function clearAppointments() {
    const patientIds = owner`select id from public.patients where full_name like ${`${TAG}%`}`;
    const appts = owner`select id from public.appointments where patient_id in (${patientIds})`;
    await owner`update public.appointment_payments set transferred_from = null where appointment_id in (${appts})`;
    await owner`delete from public.appointment_payments where appointment_id in (${appts})`;
    await owner`delete from public.appointment_prices where appointment_id in (${appts})`;
    await owner`delete from public.appointments where patient_id in (${patientIds})`;
  }

  async function cleanup() {
    const like = `${TAG}%`;
    await clearAppointments();
    await owner`delete from public.patient_professionals where patient_id in
      (select id from public.patients where full_name like ${like})`;
    await owner`delete from public.patient_private where patient_id in
      (select id from public.patients where full_name like ${like})`;
    await owner`delete from public.patients where full_name like ${like}`;
    const proIds = owner`select id from public.professionals where full_name like ${like}`;
    await owner`delete from public.professional_services where professional_id in (${proIds})`;
    await owner`delete from public.professionals where full_name like ${like}`;
    await owner`delete from public.service_prices where service_id in (select id from public.services where name like ${like})`;
    await owner`delete from public.services where name like ${like}`;
    await owner`delete from public.insurances where name like ${like}`;
    const all = Object.values(users).map((u) => u.userId);
    await owner`delete from public.profiles where id = any(${all})`;
    await owner`delete from auth.users where id = any(${all})`;
  }

  afterAll(async () => {
    try {
      await cleanup();
    } finally {
      await owner?.end({ timeout: 2 });
    }
  });

  /** Atendimento e valor copiado, montados pelo dono (a tela não cria "realizado" no futuro). */
  async function seed(over: {
    day: string;
    from: string;
    to: string;
    status?: string;
    patient?: string;
    service?: string;
    priceCents?: number | null;
    insuranceId?: string | null;
  }): Promise<string> {
    const [row] = await owner`insert into public.appointments (professional_id, patient_id, service_id, specialty, starts_at, ends_at, status, cancel_reason, created_by)
      values (${ids.pro}, ${over.patient ?? ids.p1}, ${over.service ?? ids.svc}, 'physiotherapy',
        ${at(over.from, over.day)}, ${at(over.to, over.day)}, ${over.status ?? "scheduled"},
        ${over.status === "cancelled" ? "[teste] cancelado" : null}, ${users.admin.userId}) returning id`;
    const id = row!.id as string;
    await owner`insert into public.appointment_prices (appointment_id, price_cents, insurance_id)
      values (${id}, ${over.priceCents === undefined ? 15000 : over.priceCents}, ${over.insuranceId ?? null})`;
    return id;
  }

  const paymentsOf = (appointmentId: string) =>
    owner`select * from public.appointment_payments where appointment_id = ${appointmentId} order by created_at`;
  const filters = (tab: "pendentes" | "devolver" | "recebidos", extra: Record<string, string> = {}) =>
    parseFinanceFilters({ aba: tab, profissional: ids.pro, ...extra }, today);
  const pay = (appointmentId: string, who = users.reception) =>
    registerPayment(who, { appointmentId, method: "pix", paidOn: today });

  it("registerPayment twice returns already-paid", async () => {
    await clearAppointments();
    const a = await seed({ day: D1, from: "09:00", to: "09:50" });
    const first = await registerPayment(users.reception, { appointmentId: a, method: "cash", paidOn: today });
    expect(first.ok).toBe(true);
    const [row] = await paymentsOf(a);
    expect(row).toMatchObject({ amount_cents: 15000, method: "cash", created_by: users.reception.userId, undone_at: null });
    expect(await pay(a)).toEqual({ ok: false, reason: "already-paid" });
    expect(await paymentsOf(a)).toHaveLength(1);
  });

  it("register on cancelled, on insurance and on a missing appointment is refused with the right reason", async () => {
    await clearAppointments();
    const cancelled = await seed({ day: D1, from: "09:00", to: "09:50", status: "cancelled" });
    expect(await pay(cancelled)).toEqual({ ok: false, reason: "changed" });
    const covered = await seed({ day: D1, from: "10:00", to: "10:50", patient: ids.p3, priceCents: 10000, insuranceId: ids.insurance });
    expect(await pay(covered)).toEqual({ ok: false, reason: "changed" });
    expect(await pay(randomUUID())).toEqual({ ok: false, reason: "not-found" });
    expect(await paymentsOf(cancelled)).toHaveLength(0);
    expect(await paymentsOf(covered)).toHaveLength(0);
  });

  it("cancel after payment moves it to listToRefund (and out of listPending)", async () => {
    await clearAppointments();
    const a = await seed({ day: D1, from: "09:00", to: "09:50" });
    expect((await pay(a)).ok).toBe(true);
    expect((await listPending(users.reception, "reception", filters("pendentes"))).map((r) => r.appointmentId)).not.toContain(a);

    expect((await cancelAppointment(users.reception, { id: a, reason: "[teste] cancelou" })).ok).toBe(true);
    const [payment] = await paymentsOf(a);
    const refunds = await listToRefund(users.reception, "reception", filters("devolver"));
    expect(refunds.find((r) => r.appointmentId === a)).toMatchObject({
      paymentId: payment!.id,
      amountCents: 15000,
      method: "pix",
      paidOn: today,
      status: "cancelled",
    });
  });

  it("refund removes it from listToRefund and counts in received (in and refunded)", async () => {
    await clearAppointments();
    const a = await seed({ day: D1, from: "09:00", to: "09:50" });
    await pay(a);
    await cancelAppointment(users.reception, { id: a, reason: "[teste]" });
    const [payment] = await paymentsOf(a);

    const result = await refundPayment(users.reception, { paymentId: payment!.id, refundedOn: today });
    expect(result).toEqual({ ok: true, id: payment!.id });
    expect(await refundPayment(users.reception, { paymentId: payment!.id, refundedOn: today })).toEqual({ ok: false, reason: "changed" });
    const [stamped] = await paymentsOf(a);
    expect(stamped).toMatchObject({ refunded_by: users.reception.userId });
    expect(stamped!.refunded_at).not.toBeNull();

    expect((await listToRefund(users.reception, "reception", filters("devolver"))).map((r) => r.appointmentId)).not.toContain(a);
    const received = await listReceived(users.reception, "reception", filters("recebidos", { de: today, ate: today }));
    expect(received.rows.find((r) => r.paymentId === payment!.id)).toMatchObject({ refundedOn: today, amountCents: 15000 });
    expect(received.totals).toMatchObject({ inCents: 15000, refundedCents: 15000, netCents: 0 });
    expect(received.totals.byMethod.pix).toBe(15000);
  });

  it("refund of a live appointment is refused as changed; refund needs a past-or-today date (schema)", async () => {
    await clearAppointments();
    const a = await seed({ day: D1, from: "09:00", to: "09:50" });
    await pay(a);
    const [payment] = await paymentsOf(a);
    expect(await refundPayment(users.reception, { paymentId: payment!.id, refundedOn: today })).toEqual({ ok: false, reason: "changed" });
    expect(await refundPayment(users.reception, { paymentId: randomUUID(), refundedOn: today })).toEqual({ ok: false, reason: "not-found" });
  });

  it("refund dated before the payment is refused as refund-before-payment (and the payment stays open)", async () => {
    await clearAppointments();
    const a = await seed({ day: D1, from: "09:00", to: "09:50" });
    await pay(a);
    await cancelAppointment(users.reception, { id: a, reason: "[teste]" });
    const [payment] = await paymentsOf(a);
    const dayBefore = new Date(`${today}T12:00:00Z`);
    dayBefore.setUTCDate(dayBefore.getUTCDate() - 1);
    const yesterday = dayBefore.toISOString().slice(0, 10);
    expect(await refundPayment(users.reception, { paymentId: payment!.id, refundedOn: yesterday })).toEqual({
      ok: false,
      reason: "refund-before-payment",
    });
    expect((await paymentsOf(a))[0]!.refunded_at).toBeNull();
    // no mesmo dia do pagamento vale
    expect((await refundPayment(users.reception, { paymentId: payment!.id, refundedOn: today })).ok).toBe(true);
  });

  it("an undone payment is excluded from the received rows and totals", async () => {
    await clearAppointments();
    const range = { de: today, ate: today };
    const before = await listReceived(users.reception, "reception", filters("recebidos", range));
    const a = await seed({ day: D1, from: "09:00", to: "09:50", status: "done" });
    await pay(a);
    const during = await listReceived(users.reception, "reception", filters("recebidos", range));
    expect(during.totals.inCents).toBe(before.totals.inCents + 15000);
    const [payment] = await paymentsOf(a);
    expect(during.rows.map((r) => r.paymentId)).toContain(payment!.id);

    expect((await undoPayment(users.admin, { paymentId: payment!.id })).ok).toBe(true);
    const after = await listReceived(users.reception, "reception", filters("recebidos", range));
    expect(after.rows.map((r) => r.paymentId)).not.toContain(payment!.id);
    expect(after.rows).toHaveLength(before.rows.length);
    expect(after.totals).toEqual(before.totals);
  });

  it("transfer moves money to target and counts once in listReceived", async () => {
    await clearAppointments();
    const origin = await seed({ day: D1, from: "09:00", to: "09:50" });
    const target = await seed({ day: D2, from: "09:00", to: "09:50" });
    await registerPayment(users.reception, { appointmentId: origin, method: "debit_card", paidOn: today });
    await cancelAppointment(users.reception, { id: origin, reason: "[teste]" });
    const [originPayment] = await paymentsOf(origin);

    const targets = await listTransferTargets(users.reception, "reception", originPayment!.id);
    expect(targets.map((t) => t.appointmentId)).toEqual([target]);
    expect(targets[0]).toMatchObject({ priceCents: 15000, status: "scheduled" });

    const result = await transferPayment(users.reception, { paymentId: originPayment!.id, targetAppointmentId: target });
    expect(result.ok).toBe(true);
    const [destination] = await paymentsOf(target);
    expect(destination).toMatchObject({ transferred_from: originPayment!.id, method: "debit_card", amount_cents: 15000 });

    expect((await listToRefund(users.reception, "reception", filters("devolver"))).map((r) => r.appointmentId)).not.toContain(origin);
    const received = await listReceived(users.reception, "reception", filters("recebidos", { de: today, ate: today }));
    expect(received.rows.map((r) => r.paymentId)).toEqual([destination!.id]);
    expect(received.totals).toMatchObject({ inCents: 15000, refundedCents: 0, netCents: 15000 });
    const charges = await listCharges(users.reception, "reception", [origin, target]);
    expect(charges[target]!.situation.kind).toBe("paid");
    expect(charges[origin]!.situation.kind).toBe("none");
  });

  it("transfer to an invalid target (other patient, other value, already paid, itself) is invalid-target", async () => {
    await clearAppointments();
    const origin = await seed({ day: D1, from: "09:00", to: "09:50" });
    await pay(origin);
    await cancelAppointment(users.reception, { id: origin, reason: "[teste]" });
    const [originPayment] = await paymentsOf(origin);
    const paymentId = originPayment!.id as string;

    const otherPatient = await seed({ day: D2, from: "09:00", to: "09:50", patient: ids.p2 });
    const otherValue = await seed({ day: D2, from: "10:00", to: "10:50", priceCents: 9000 });
    const paid = await seed({ day: D2, from: "11:00", to: "11:50" });
    await pay(paid);
    for (const targetAppointmentId of [otherPatient, otherValue, paid, origin]) {
      expect(await transferPayment(users.reception, { paymentId, targetAppointmentId })).toEqual({ ok: false, reason: "invalid-target" });
    }
    expect(await transferPayment(users.reception, { paymentId, targetAppointmentId: randomUUID() })).toEqual({ ok: false, reason: "not-found" });
    expect(await transferPayment(users.reception, { paymentId: randomUUID(), targetAppointmentId: paid })).toEqual({ ok: false, reason: "not-found" });
    expect(await paymentsOf(otherPatient)).toHaveLength(0);
  });

  it("undo destination puts origin back in listToRefund", async () => {
    await clearAppointments();
    const origin = await seed({ day: D1, from: "09:00", to: "09:50" });
    const target = await seed({ day: D2, from: "09:00", to: "09:50" });
    await pay(origin);
    await cancelAppointment(users.reception, { id: origin, reason: "[teste]" });
    const [originPayment] = await paymentsOf(origin);
    await transferPayment(users.reception, { paymentId: originPayment!.id, targetAppointmentId: target });
    const [destination] = await paymentsOf(target);

    expect(await undoPayment(users.admin, { paymentId: destination!.id })).toEqual({ ok: true, id: destination!.id });
    const [undone] = await paymentsOf(target);
    expect(undone).toMatchObject({ undone_by: users.admin.userId });
    expect(undone!.undone_at).not.toBeNull();

    const refunds = await listToRefund(users.reception, "reception", filters("devolver"));
    expect(refunds.map((r) => r.appointmentId)).toContain(origin);
    expect(refunds.map((r) => r.appointmentId)).not.toContain(target);
    expect(await undoPayment(users.admin, { paymentId: destination!.id })).toEqual({ ok: false, reason: "changed" });
  });

  it("undoing the destination is replaced when the origin was charged again meanwhile", async () => {
    await clearAppointments();
    const origin = await seed({ day: D1, from: "09:00", to: "09:50" });
    const target = await seed({ day: D2, from: "09:00", to: "09:50" });
    await pay(origin);
    await cancelAppointment(users.reception, { id: origin, reason: "[teste]" });
    const [originPayment] = await paymentsOf(origin);
    await transferPayment(users.reception, { paymentId: originPayment!.id, targetAppointmentId: target });
    // A Falta foi corrigida para Realizada e a origem recebeu um pagamento novo.
    await owner`update public.appointments set status = 'done', cancel_reason = null where id = ${origin}`;
    expect((await pay(origin)).ok).toBe(true);
    const destination = (await paymentsOf(target))[0]!;

    expect(await undoPayment(users.admin, { paymentId: destination.id })).toEqual({ ok: false, reason: "replaced" });
    expect((await paymentsOf(target))[0]!.undone_at).toBeNull();
  });

  it("undoing the destination is replaced when the origin became insurance or was repriced meanwhile", async () => {
    for (const change of ["insurance", "repriced"] as const) {
      await clearAppointments();
      const origin = await seed({ day: D1, from: "09:00", to: "09:50", patient: ids.p3 });
      const target = await seed({ day: D2, from: "09:00", to: "09:50", patient: ids.p3 });
      await pay(origin);
      await cancelAppointment(users.reception, { id: origin, reason: "[teste]" });
      const [originPayment] = await paymentsOf(origin);
      expect((await transferPayment(users.reception, { paymentId: originPayment!.id, targetAppointmentId: target })).ok).toBe(true);
      // A Falta foi corrigida para Realizada e a forma de atendimento da origem mudou (O não valia: a troca passa).
      await owner`update public.appointments set status = 'done', cancel_reason = null where id = ${origin}`;
      if (change === "insurance") {
        expect(await changePayer(users.reception, { appointmentId: origin, payer: "insurance" })).toEqual({ ok: true, id: origin });
      } else {
        await owner`update public.service_prices set price_cents = 16000 where service_id = ${ids.svc} and insurance_id is null`;
        try {
          expect((await changePayer(users.reception, { appointmentId: origin, payer: "insurance" })).ok).toBe(true);
          expect((await changePayer(users.reception, { appointmentId: origin, payer: "particular" })).ok).toBe(true);
        } finally {
          await owner`update public.service_prices set price_cents = 15000 where service_id = ${ids.svc} and insurance_id is null`;
        }
      }
      const destination = (await paymentsOf(target))[0]!;
      expect(await undoPayment(users.admin, { paymentId: destination.id })).toEqual({ ok: false, reason: "replaced" });
      expect((await paymentsOf(target))[0]!.undone_at).toBeNull();
    }
  });

  it("undoing a payment that has a live destination is changed", async () => {
    await clearAppointments();
    const origin = await seed({ day: D1, from: "09:00", to: "09:50" });
    const target = await seed({ day: D2, from: "09:00", to: "09:50" });
    await pay(origin);
    await cancelAppointment(users.reception, { id: origin, reason: "[teste]" });
    const [originPayment] = await paymentsOf(origin);
    await transferPayment(users.reception, { paymentId: originPayment!.id, targetAppointmentId: target });
    expect(await undoPayment(users.admin, { paymentId: originPayment!.id })).toEqual({ ok: false, reason: "changed" });
  });

  it("reception undo is not-allowed", async () => {
    await clearAppointments();
    const a = await seed({ day: D1, from: "09:00", to: "09:50" });
    await pay(a);
    const [payment] = await paymentsOf(a);
    expect(await undoPayment(users.reception, { paymentId: payment!.id })).toEqual({ ok: false, reason: "not-allowed" });
    expect((await paymentsOf(a))[0]!.undone_at).toBeNull();
    expect(await undoPayment(users.admin, { paymentId: randomUUID() })).toEqual({ ok: false, reason: "not-found" });
  });

  it("undo makes the appointment pending again", async () => {
    await clearAppointments();
    const a = await seed({ day: D1, from: "09:00", to: "09:50", status: "done" });
    await pay(a);
    let charges = await listCharges(users.admin, "admin", [a]);
    expect(charges[a]!.situation.kind).toBe("paid");
    const [payment] = await paymentsOf(a);
    await undoPayment(users.admin, { paymentId: payment!.id });
    charges = await listCharges(users.admin, "admin", [a]);
    expect(charges[a]!.situation).toEqual({ kind: "pending", due: true });
    expect(charges[a]!.history).toHaveLength(1);
    expect(await pay(a)).toMatchObject({ ok: true });
  });

  it("listPending without period includes old dues; a period cuts by the appointment date", async () => {
    await clearAppointments();
    const due = await seed({ day: D1, from: "09:00", to: "09:50", status: "done" });
    const future = await seed({ day: D3, from: "09:00", to: "09:50", status: "confirmed" });
    const paid = await seed({ day: D1, from: "10:00", to: "10:50", status: "done" });
    const cancelled = await seed({ day: D1, from: "11:00", to: "11:50", status: "cancelled" });
    const noPrice = await seed({ day: D1, from: "12:00", to: "12:50", status: "done", priceCents: 0 });
    const covered = await seed({ day: D1, from: "13:00", to: "13:50", status: "done", patient: ids.p3, priceCents: 10000, insuranceId: ids.insurance });
    await pay(paid);

    const all = await listPending(users.reception, "reception", filters("pendentes"));
    const byId = new Map(all.map((row) => [row.appointmentId, row]));
    expect([...byId.keys()].sort()).toEqual([due, future].sort());
    expect(byId.get(due)).toMatchObject({ due: true, priceCents: 15000, status: "done" });
    expect(byId.get(future)).toMatchObject({ due: false });
    expect(all[0]!.appointmentId).toBe(due);
    for (const excluded of [paid, cancelled, noPrice, covered]) expect(byId.has(excluded)).toBe(false);

    const onlyLater = await listPending(users.reception, "reception", filters("pendentes", { de: D2 }));
    expect(onlyLater.map((r) => r.appointmentId)).toEqual([future]);
    const onlyFirstDay = await listPending(users.reception, "reception", filters("pendentes", { de: D1, ate: D1 }));
    expect(onlyFirstDay.map((r) => r.appointmentId)).toEqual([due]);
  });

  it("listCharges for professional returns {} and runs no query", async () => {
    // userId inválido: qualquer ida ao banco (`withUser`) lançaria. Voltar {} prova que não houve consulta.
    const nobody = { userId: "sem-consulta" };
    expect(await listCharges(nobody, "professional", [randomUUID()])).toEqual({});
    expect(await listPending(nobody, "professional", filters("pendentes"))).toEqual([]);
    expect(await listToRefund(nobody, "professional", filters("devolver"))).toEqual([]);
    expect(await listReceived(nobody, "professional", filters("recebidos"))).toMatchObject({ rows: [], totals: { inCents: 0 } });
    expect(await listTransferTargets(nobody, "professional", randomUUID())).toEqual([]);
    expect(await getPayerOptions(nobody, "professional", { patientId: ids.p1, serviceId: ids.svc })).toBeNull();
  });

  it("changePayer with open payment returns changed", async () => {
    await clearAppointments();
    const a = await seed({ day: D1, from: "09:00", to: "09:50", patient: ids.p3 });
    await pay(a);
    expect(await changePayer(users.reception, { appointmentId: a, payer: "insurance" })).toEqual({ ok: false, reason: "changed" });
    const [price] = await owner`select price_cents, insurance_id from public.appointment_prices where appointment_id = ${a}`;
    expect(price).toMatchObject({ price_cents: 15000, insurance_id: null });
  });

  it("changePayer switches particular <-> insurance (value from the catalog) and refuses without insurance or price", async () => {
    await clearAppointments();
    const a = await seed({ day: D1, from: "09:00", to: "09:50", patient: ids.p3 });
    expect(await changePayer(users.reception, { appointmentId: a, payer: "insurance" })).toEqual({ ok: true, id: a });
    const [covered] = await owner`select price_cents, insurance_id from public.appointment_prices where appointment_id = ${a}`;
    expect(covered).toMatchObject({ price_cents: 10000, insurance_id: ids.insurance });
    expect(await changePayer(users.admin, { appointmentId: a, payer: "particular" })).toEqual({ ok: true, id: a });
    const [own] = await owner`select price_cents, insurance_id from public.appointment_prices where appointment_id = ${a}`;
    expect(own).toMatchObject({ price_cents: 15000, insurance_id: null });

    const noInsurance = await seed({ day: D1, from: "10:00", to: "10:50", patient: ids.p1 });
    expect(await changePayer(users.reception, { appointmentId: noInsurance, payer: "insurance" })).toEqual({ ok: false, reason: "changed" });

    const noCatalogPrice = await seed({ day: D1, from: "11:00", to: "11:50", patient: ids.p3, service: ids.svcNoPrice, priceCents: null, insuranceId: ids.insurance });
    expect(await changePayer(users.reception, { appointmentId: noCatalogPrice, payer: "particular" })).toEqual({ ok: false, reason: "no-price" });

    const cancelled = await seed({ day: D1, from: "12:00", to: "12:50", patient: ids.p3, status: "cancelled" });
    expect(await changePayer(users.reception, { appointmentId: cancelled, payer: "insurance" })).toEqual({ ok: false, reason: "changed" });
    expect(await changePayer(users.reception, { appointmentId: randomUUID(), payer: "insurance" })).toEqual({ ok: false, reason: "not-found" });
  });

  it("changePayer to the payer the appointment already has is changed (no repricing)", async () => {
    await clearAppointments();
    const own = await seed({ day: D1, from: "09:00", to: "09:50", patient: ids.p3, priceCents: 9000 });
    expect(await changePayer(users.reception, { appointmentId: own, payer: "particular" })).toEqual({ ok: false, reason: "changed" });
    const covered = await seed({ day: D1, from: "10:00", to: "10:50", patient: ids.p3, priceCents: 7000, insuranceId: ids.insurance });
    expect(await changePayer(users.reception, { appointmentId: covered, payer: "insurance" })).toEqual({ ok: false, reason: "changed" });
    const prices = await owner`select appointment_id, price_cents from public.appointment_prices where appointment_id in (${own}, ${covered})`;
    expect(Object.fromEntries(prices.map((p) => [p.appointment_id, p.price_cents]))).toEqual({ [own]: 9000, [covered]: 7000 });
  });

  it("getPayerOptions follows the catalog and the patient's active insurance", async () => {
    expect(await getPayerOptions(users.reception, "reception", { patientId: ids.p1, serviceId: ids.svc })).toEqual({
      default: "particular",
      particular: { priceCents: 15000 },
      insurance: null,
    });
    expect(await getPayerOptions(users.admin, "admin", { patientId: ids.p3, serviceId: ids.svc })).toEqual({
      default: "insurance",
      particular: { priceCents: 15000 },
      insurance: { name: `${TAG} Plano`, priceCents: 10000 },
    });
    expect(await getPayerOptions(users.admin, "admin", { patientId: ids.p3, serviceId: ids.svcNoPrice })).toEqual({
      default: "insurance",
      particular: { priceCents: null },
      insurance: { name: `${TAG} Plano`, priceCents: null },
    });
  });

  it("listCharges: situations, history and unknown ids", async () => {
    await clearAppointments();
    const pending = await seed({ day: D1, from: "09:00", to: "09:50", status: "done" });
    const covered = await seed({ day: D1, from: "10:00", to: "10:50", patient: ids.p3, priceCents: 10000, insuranceId: ids.insurance });
    const paid = await seed({ day: D1, from: "11:00", to: "11:50" });
    await pay(paid);
    const unknown = randomUUID();
    const charges = await listCharges(users.reception, "reception", [pending, covered, paid, unknown]);
    expect(charges[pending]).toMatchObject({ situation: { kind: "pending", due: true }, payer: { insuranceId: null, priceCents: 15000 }, history: [] });
    expect(charges[covered]).toMatchObject({ situation: { kind: "insurance" }, payer: { insuranceId: ids.insurance, insuranceName: `${TAG} Plano` } });
    expect(charges[paid]!.situation.kind).toBe("paid");
    expect(charges[paid]!.history).toHaveLength(1);
    expect(charges[paid]!.history[0]).toMatchObject({ appointmentId: paid, amountCents: 15000, method: "pix", paidOn: today, undoneAt: null });
    expect(unknown in charges).toBe(false);
    expect(await listCharges(users.reception, "reception", [])).toEqual({});
  });
});
