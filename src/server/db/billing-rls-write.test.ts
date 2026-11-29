import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type BillingSeed, PRICE_CENTS, seedBilling } from "./billing-rls-fixture";
import type { Tx } from "./client";
import { attempt, createRlsHarness, hasDb } from "./rls-harness";
import { appointmentPayments, appointmentPrices, appointments } from "./schema";

/**
 * RLS da cobrança (Fase 5A), parte 2: ESCRITA, CHECKs e gatilhos de `appointment_payments` contra o
 * Supabase DEV, só dados FICTÍCIOS, transações sempre revertidas. Regras:
 *  - só admin e recepção registram; o valor vem SEMPRE do banco (cópia do valor do atendimento);
 *    `created_by` e `created_at` também; só atendimento particular com valor, em Agendada, Confirmada
 *    ou Realizada; data do pagamento não futura; um pagamento VALENDO por atendimento (23505);
 *  - desfazer é só do admin; devolver (admin ou recepção) só em Cancelada ou Falta; um fim por vez, o
 *    pagamento encerrado não muda mais; identidade e valores imutáveis; sem DELETE;
 *  - transferência: leva o pagamento de um atendimento Cancelado/Falta para outro do MESMO paciente,
 *    particular, com o MESMO valor; a origem só tem um destino vivo; desfazer o destino reabre a origem.
 * Dentro de cada teste, monte o estado como DONO antes do primeiro `as(...)`: o papel é trocado, mas o
 * `auth.uid()` do `as` anterior continuaria valendo para o dono.
 */
describe.skipIf(!hasDb)("RLS da cobrança: escrita, constraints e gatilhos (integração, Supabase dev)", () => {
  const harness = createRlsHarness();
  const shared = harness.shared((tx, ids) => seedBilling(tx, ids, "Billing Write"));
  beforeAll(async () => {
    harness.connect();
    await shared.open();
  }, 60_000);
  afterAll(async () => {
    await shared.close();
    await harness.close();
  });

  const PAST = "2026-11-01";
  type NewPayment = typeof appointmentPayments.$inferInsert;
  /** Valor 1 de propósito: o banco tem de sobrescrever com o valor do atendimento. */
  const pay = (tx: Tx, appointmentId: string, over: Partial<NewPayment> = {}) =>
    tx
      .insert(appointmentPayments)
      .values({ appointmentId, amountCents: 1, method: "cash", paidOn: PAST, ...over })
      .returning();
  const transfer = (tx: Tx, appointmentId: string, from: string, over: Partial<NewPayment> = {}) =>
    pay(tx, appointmentId, { transferredFrom: from, ...over });
  const row = async (tx: Tx, id: string) =>
    (await tx.select().from(appointmentPayments).where(eq(appointmentPayments.id, id)))[0];
  const undo = (tx: Tx, id: string, set: Partial<NewPayment> = {}) =>
    tx
      .update(appointmentPayments)
      .set({ undoneAt: new Date("2020-01-01T00:00:00Z"), undoneBy: null, ...set })
      .where(eq(appointmentPayments.id, id))
      .returning();
  const refund = (tx: Tx, id: string, refundedOn = PAST) =>
    tx.update(appointmentPayments).set({ refundedOn }).where(eq(appointmentPayments.id, id)).returning();
  /** Inserção do DONO (os gatilhos deixam passar quem não tem `auth.uid()`). */
  const ownerPay = (tx: Tx, appointmentId: string, over: Partial<NewPayment> = {}) =>
    pay(tx, appointmentId, { amountCents: PRICE_CENTS, method: "pix", createdBy: null, ...over });
  const setStatus = (tx: Tx, id: string, status: "scheduled" | "confirmed" | "done" | "cancelled" | "no_show") =>
    tx
      .update(appointments)
      .set({ status, cancelReason: status === "cancelled" ? "[teste] cancelado" : null })
      .where(eq(appointments.id, id));

  describe("registrar pagamento", () => {
    it("a recepção registra e o banco carimba valor, autor e hora (o cliente não decide)", async () => {
      await shared.run(async ({ tx, ids, as, seed: s }) => {
        await as(ids.reception);
        const [created] = await pay(tx, s.apScheduled, { createdBy: ids.admin });
        expect(created).toMatchObject({ amountCents: PRICE_CENTS, createdBy: ids.reception, method: "cash", transferredFrom: null });
        const [stamp] = await tx.execute<{ same: boolean }>(
          sql`select created_at = now() as same from public.appointment_payments where id = ${created!.id}`,
        );
        expect(stamp?.same).toBe(true);
      });
    });

    it("o admin também registra (em atendimento confirmado)", async () => {
      await shared.run(async ({ tx, ids, as, seed: s }) => {
        await as(ids.admin);
        const [created] = await pay(tx, s.apConfirmed, { method: "credit_card" });
        expect(created).toMatchObject({ amountCents: PRICE_CENTS, createdBy: ids.admin, method: "credit_card" });
      });
    });

    it("o profissional não registra (42501) e o aal1 também não (42501)", async () => {
      await shared.run(async ({ tx, ids, as, seed: s }) => {
        await as(ids.professional);
        expect(await attempt(tx, (x) => pay(x, s.apScheduled))).toBe("42501");
        await as(ids.professional2);
        expect(await attempt(tx, (x) => pay(x, s.apScheduled))).toBe("42501");
        await as(ids.admin, "aal1");
        expect(await attempt(tx, (x) => pay(x, s.apScheduled))).toBe("42501");
        await as(ids.reception, "aal1");
        expect(await attempt(tx, (x) => pay(x, s.apScheduled))).toBe("42501");
      });
    });

    it.each(["stranger", "inactive", "deleted"] as const)("usuário %s não registra (42501)", async (who) => {
      await shared.run(async ({ tx, ids, as, seed: s }) => {
        await as(ids[who]);
        expect(await attempt(tx, (x) => pay(x, s.apScheduled))).toBe("42501");
      });
    });

    it("recusa pagamento em atendimento cancelado ou em falta (23514)", async () => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        // sem pagamento vivo nos dois: o gatilho decide pelo status, não pela duplicata
        await asOwner();
        await tx.execute(sql`delete from public.appointment_payments where id = ${s.paymentToRefund}`);
        await as(ids.reception);
        expect(await attempt(tx, (x) => pay(x, s.apCancelled))).toBe("23514");
        expect(await attempt(tx, (x) => pay(x, s.apNoShow))).toBe("23514");
      });
    });

    it("recusa convênio e valor zero (23514)", async () => {
      await shared.run(async ({ tx, ids, as, seed: s }) => {
        await as(ids.reception);
        expect(await attempt(tx, (x) => pay(x, s.apInsurance))).toBe("23514");
        expect(await attempt(tx, (x) => pay(x, s.apZero))).toBe("23514");
      });
    });

    it("recusa atendimento sem linha de valor (23514)", async () => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        await asOwner();
        await tx.delete(appointmentPrices).where(eq(appointmentPrices.appointmentId, s.apScheduled));
        await as(ids.reception);
        expect(await attempt(tx, (x) => pay(x, s.apScheduled))).toBe("23514");
      });
    });

    it("recusa atendimento que a pessoa não enxerga ou que não existe (42501)", async () => {
      await shared.run(async ({ tx, ids, as }) => {
        await as(ids.reception);
        expect(await attempt(tx, (x) => pay(x, crypto.randomUUID()))).toBe("42501");
      });
    });

    it("recusa data de pagamento futura (23514); hoje e o passado valem", async () => {
      await shared.run(async ({ tx, ids, as, seed: s }) => {
        await as(ids.reception);
        expect(await attempt(tx, (x) => pay(x, s.apScheduled, { paidOn: "2099-01-01" }))).toBe("23514");
        expect(await attempt(tx, (x) => pay(x, s.apScheduled, { paidOn: "2031-07-07" }))).toBe("23514");
        const [today] = await tx.execute<{ d: string }>(sql`select (now() at time zone 'America/Sao_Paulo')::date::text as d`);
        const [created] = await pay(tx, s.apScheduled, { paidOn: today!.d });
        expect(created?.paidOn).toBe(today!.d);
      });
    });

    it("recusa fim (desfeito ou devolvido) já preenchido na criação (23514)", async () => {
      await shared.run(async ({ tx, ids, as, seed: s }) => {
        await as(ids.admin);
        const undone = { undoneAt: new Date(), undoneBy: ids.admin };
        const refunded = { refundedOn: PAST, refundedAt: new Date(), refundedBy: ids.admin };
        expect(await attempt(tx, (x) => pay(x, s.apScheduled, undone))).toBe("23514");
        expect(await attempt(tx, (x) => pay(x, s.apScheduled, refunded))).toBe("23514");
      });
    });

    it("o segundo pagamento aberto no mesmo atendimento é recusado (23505)", async () => {
      await shared.run(async ({ tx, ids, as, seed: s }) => {
        await as(ids.reception);
        expect(await attempt(tx, (x) => pay(x, s.apDone))).toBe("23505");
        await as(ids.admin);
        expect(await attempt(tx, (x) => pay(x, s.apDone))).toBe("23505");
      });
    });

    it("depois de desfeito, um novo pagamento no mesmo atendimento é aceito", async () => {
      await shared.run(async ({ tx, ids, as, seed: s }) => {
        await as(ids.admin);
        await undo(tx, s.paymentPaid);
        const [created] = await pay(tx, s.apDone);
        expect(created?.amountCents).toBe(PRICE_CENTS);
      });
    });

    it("a falta corrigida para realizada, depois de a origem ser transferida, aceita um pagamento novo", async () => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        await asOwner();
        const [origin] = await ownerPay(tx, s.apNoShow);
        await ownerPay(tx, s.apTarget, { transferredFrom: origin!.id });
        await setStatus(tx, s.apNoShow, "done");
        await as(ids.reception);
        const [created] = await pay(tx, s.apNoShow);
        expect(created).toMatchObject({ appointmentId: s.apNoShow, amountCents: PRICE_CENTS, transferredFrom: null });
        // enquanto o destino vive, a origem continua sem poder ser desfeita nem devolvida
        await as(ids.admin);
        expect(await attempt(tx, (x) => undo(x, origin!.id))).toBe("23514");
      });
    });

    it("a falta com a origem ainda sem destino conta como pagamento valendo (23505)", async () => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        await asOwner();
        await ownerPay(tx, s.apNoShow);
        await setStatus(tx, s.apNoShow, "done");
        await as(ids.reception);
        expect(await attempt(tx, (x) => pay(x, s.apNoShow))).toBe("23505");
      });
    });
  });

  describe("desfazer e devolver", () => {
    it("a recepção não desfaz (42501)", async () => {
      await shared.run(async ({ tx, ids, as, seed: s }) => {
        await as(ids.reception);
        expect(await attempt(tx, (x) => undo(x, s.paymentPaid))).toBe("42501");
        expect((await row(tx, s.paymentPaid))?.undoneAt).toBeNull();
      });
    });

    it("o profissional não desfaz nem devolve (a RLS não lhe mostra a linha: nenhuma linha alterada)", async () => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        await as(ids.professional);
        expect(await undo(tx, s.paymentPaid)).toHaveLength(0);
        expect(await refund(tx, s.paymentToRefund)).toHaveLength(0);
        await asOwner();
        expect((await row(tx, s.paymentPaid))?.undoneAt).toBeNull();
        expect((await row(tx, s.paymentToRefund))?.refundedAt).toBeNull();
      });
    });

    it("o admin desfaz e o banco carimba data e autor (o cliente não decide)", async () => {
      await shared.run(async ({ tx, ids, as, seed: s }) => {
        await as(ids.admin);
        const [done] = await undo(tx, s.paymentPaid, { undoneBy: ids.reception });
        expect(done?.undoneBy).toBe(ids.admin);
        const [stamp] = await tx.execute<{ same: boolean }>(
          sql`select undone_at = now() as same from public.appointment_payments where id = ${s.paymentPaid}`,
        );
        expect(stamp?.same).toBe(true);
        expect(done?.refundedAt).toBeNull();
      });
    });

    it("um pagamento desfeito ou devolvido não muda mais (42501)", async () => {
      await shared.run(async ({ tx, ids, as, seed: s }) => {
        await as(ids.admin);
        await undo(tx, s.paymentPaid);
        await refund(tx, s.paymentToRefund);
        expect(await attempt(tx, (x) => undo(x, s.paymentPaid))).toBe("42501");
        expect(await attempt(tx, (x) => refund(x, s.paymentPaid))).toBe("42501");
        expect(await attempt(tx, (x) => undo(x, s.paymentToRefund))).toBe("42501");
        expect(await attempt(tx, (x) => refund(x, s.paymentToRefund, "2026-11-02"))).toBe("42501");
        expect(await attempt(tx, (x) => x.update(appointmentPayments).set({ undoneAt: null, undoneBy: null }).where(eq(appointmentPayments.id, s.paymentPaid)))).toBe("42501");
      });
    });

    it("valor, forma, data, atendimento e autor são imutáveis (42501)", async () => {
      await shared.run(async ({ tx, ids, as, seed: s }) => {
        await as(ids.admin);
        const touch = (set: Partial<NewPayment>) => attempt(tx, (x) => x.update(appointmentPayments).set(set).where(eq(appointmentPayments.id, s.paymentPaid)));
        expect(await touch({ amountCents: 1 })).toBe("42501");
        expect(await touch({ method: "cash" })).toBe("42501");
        expect(await touch({ paidOn: PAST })).toBe("42501");
        expect(await touch({ appointmentId: s.apScheduled })).toBe("42501");
        expect(await touch({ transferredFrom: s.paymentToRefund })).toBe("42501");
        expect(await touch({ createdBy: ids.reception })).toBe("42501");
        expect(await touch({ createdAt: new Date("2020-01-01T00:00:00Z") })).toBe("42501");
      });
    });

    it("só se devolve em atendimento cancelado ou em falta (23514)", async () => {
      await shared.run(async ({ tx, ids, as, seed: s }) => {
        await as(ids.reception);
        expect(await attempt(tx, (x) => refund(x, s.paymentPaid))).toBe("23514");
        const [done] = await refund(tx, s.paymentToRefund);
        expect(done).toMatchObject({ refundedOn: PAST, refundedBy: ids.reception, undoneAt: null });
        const [stamp] = await tx.execute<{ same: boolean }>(
          sql`select refunded_at = now() as same from public.appointment_payments where id = ${s.paymentToRefund}`,
        );
        expect(stamp?.same).toBe(true);
      });
    });

    it("o admin também devolve; a data da devolução não pode ser futura (23514)", async () => {
      await shared.run(async ({ tx, ids, as, seed: s }) => {
        await as(ids.admin);
        expect(await attempt(tx, (x) => refund(x, s.paymentToRefund, "2099-01-01"))).toBe("23514");
        const [done] = await refund(tx, s.paymentToRefund);
        expect(done?.refundedBy).toBe(ids.admin);
      });
    });

    it("a data da devolução não pode ser anterior à do pagamento (23514); no mesmo dia vale", async () => {
      await shared.run(async ({ tx, ids, as, seed: s }) => {
        await as(ids.admin);
        // paymentToRefund foi pago em 2026-11-01
        expect(await attempt(tx, (x) => refund(x, s.paymentToRefund, "2026-10-31"))).toBe("23514");
        const [done] = await refund(tx, s.paymentToRefund, "2026-11-01");
        expect(done?.refundedOn).toBe("2026-11-01");
      });
    });

    it("devolve também o pagamento de uma falta", async () => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        await asOwner();
        const [origin] = await ownerPay(tx, s.apNoShow);
        await as(ids.reception);
        const [done] = await refund(tx, origin!.id);
        expect(done?.refundedBy).toBe(ids.reception);
      });
    });

    it("exatamente um fim por vez: os dois juntos ou nenhum são recusados (42501)", async () => {
      await shared.run(async ({ tx, ids, as, seed: s }) => {
        await as(ids.admin);
        const touch = (set: Partial<NewPayment>) =>
          attempt(tx, (x) => x.update(appointmentPayments).set(set).where(eq(appointmentPayments.id, s.paymentToRefund)));
        expect(await touch({ undoneAt: new Date(), refundedOn: PAST })).toBe("42501");
        expect(await touch({ undoneAt: null })).toBe("42501");
      });
    });

    it("sem privilégio de DELETE: ninguém apaga pagamento (42501)", async () => {
      await shared.run(async ({ tx, ids, as, seed: s }) => {
        for (const who of ["admin", "reception", "professional"] as const) {
          await as(ids[who]);
          expect(await attempt(tx, (x) => x.delete(appointmentPayments).where(eq(appointmentPayments.id, s.paymentPaid)))).toBe("42501");
        }
      });
    });
  });

  describe("transferência de pagamento", () => {
    /** Transfere `paymentToRefund` (atendimento cancelado do paciente 1) para `apTarget`, como recepção. */
    const doTransfer = async (tx: Tx, s: BillingSeed, to = s.apTarget, from = s.paymentToRefund) =>
      (await transfer(tx, to, from, { method: "credit_card", paidOn: "2026-11-02" }))[0]!;

    it("leva o pagamento para outro atendimento particular do mesmo paciente e do mesmo valor", async () => {
      await shared.run(async ({ tx, ids, as, seed: s }) => {
        await as(ids.reception);
        const destination = await doTransfer(tx, s);
        expect(destination).toMatchObject({
          appointmentId: s.apTarget,
          amountCents: PRICE_CENTS,
          method: "pix", // da origem, não o que o cliente mandou
          paidOn: PAST, // da origem
          transferredFrom: s.paymentToRefund,
          createdBy: ids.reception,
        });
      });
    });

    it("recusa alvo de outro paciente (23514)", async () => {
      await shared.run(async ({ tx, ids, as, seed: s }) => {
        await as(ids.reception);
        expect(await attempt(tx, (x) => doTransfer(x, s, s.apOtherPatient))).toBe("23514");
      });
    });

    it("recusa alvo com valor diferente (23514)", async () => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        await asOwner();
        await tx.update(appointmentPrices).set({ priceCents: PRICE_CENTS + 1 }).where(eq(appointmentPrices.appointmentId, s.apTarget));
        await as(ids.reception);
        expect(await attempt(tx, (x) => doTransfer(x, s))).toBe("23514");
      });
    });

    it("recusa alvo cancelado ou em falta (23514)", async () => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        await asOwner();
        await setStatus(tx, s.apTarget, "cancelled");
        await setStatus(tx, s.apConfirmed, "no_show");
        await as(ids.reception);
        expect(await attempt(tx, (x) => doTransfer(x, s))).toBe("23514");
        expect(await attempt(tx, (x) => doTransfer(x, s, s.apConfirmed))).toBe("23514");
      });
    });

    it("recusa alvo de convênio (23514)", async () => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        await asOwner();
        const [origin] = await ownerPay(tx, s.apNoShow);
        await tx.update(appointments).set({ patientId: s.p4 }).where(eq(appointments.id, s.apNoShow));
        await as(ids.reception);
        expect(await attempt(tx, (x) => doTransfer(x, s, s.apInsurance, origin!.id))).toBe("23514");
      });
    });

    it("recusa origem em atendimento vivo (23514)", async () => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        await asOwner();
        const [origin] = await ownerPay(tx, s.apScheduled);
        await as(ids.reception);
        expect(await attempt(tx, (x) => doTransfer(x, s, s.apTarget, origin!.id))).toBe("23514");
      });
    });

    it("recusa origem desfeita ou devolvida (23514)", async () => {
      await shared.run(async ({ tx, ids, as, seed: s }) => {
        await as(ids.admin);
        await refund(tx, s.paymentToRefund);
        expect(await attempt(tx, (x) => doTransfer(x, s))).toBe("23514");
      });
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        await asOwner();
        const [origin] = await ownerPay(tx, s.apNoShow);
        await as(ids.admin);
        await undo(tx, origin!.id);
        expect(await attempt(tx, (x) => doTransfer(x, s, s.apTarget, origin!.id))).toBe("23514");
      });
    });

    it("recusa origem inexistente (23514)", async () => {
      await shared.run(async ({ tx, ids, as, seed: s }) => {
        await as(ids.reception);
        expect(await attempt(tx, (x) => doTransfer(x, s, s.apTarget, crypto.randomUUID()))).toBe("23514");
      });
    });

    it("recusa origem que já tem destino vivo (23514)", async () => {
      await shared.run(async ({ tx, ids, as, seed: s }) => {
        await as(ids.reception);
        await doTransfer(tx, s);
        expect(await attempt(tx, (x) => doTransfer(x, s, s.apConfirmed))).toBe("23514");
      });
    });

    it("destino que já tem pagamento valendo é recusado (23505)", async () => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        await asOwner();
        await ownerPay(tx, s.apTarget);
        await as(ids.reception);
        expect(await attempt(tx, (x) => doTransfer(x, s))).toBe("23505");
      });
    });

    it("desfazer o destino reabre a origem: um novo destino é aceito", async () => {
      await shared.run(async ({ tx, ids, as, seed: s }) => {
        await as(ids.reception);
        const first = await doTransfer(tx, s);
        await as(ids.admin);
        await undo(tx, first.id);
        await as(ids.reception);
        const second = await doTransfer(tx, s, s.apConfirmed);
        expect(second).toMatchObject({ appointmentId: s.apConfirmed, transferredFrom: s.paymentToRefund });
      });
    });

    it("a recepção não desfaz o destino (42501)", async () => {
      await shared.run(async ({ tx, ids, as, seed: s }) => {
        await as(ids.reception);
        const destination = await doTransfer(tx, s);
        expect(await attempt(tx, (x) => undo(x, destination.id))).toBe("42501");
      });
    });

    it("não desfaz nem devolve uma origem com destino vivo (23514)", async () => {
      await shared.run(async ({ tx, ids, as, seed: s }) => {
        await as(ids.reception);
        await doTransfer(tx, s);
        expect(await attempt(tx, (x) => refund(x, s.paymentToRefund))).toBe("23514");
        await as(ids.admin);
        expect(await attempt(tx, (x) => undo(x, s.paymentToRefund))).toBe("23514");
        expect(await attempt(tx, (x) => refund(x, s.paymentToRefund))).toBe("23514");
      });
    });

    it("depois de desfeito o destino, a origem volta a poder ser devolvida", async () => {
      await shared.run(async ({ tx, ids, as, seed: s }) => {
        await as(ids.reception);
        const destination = await doTransfer(tx, s);
        await as(ids.admin);
        await undo(tx, destination.id);
        const [done] = await refund(tx, s.paymentToRefund);
        expect(done?.refundedBy).toBe(ids.admin);
      });
    });

    it("não desfaz o destino se isso reabrir uma origem cujo atendimento já foi cobrado de novo (23505)", async () => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        await asOwner();
        const [origin] = await ownerPay(tx, s.apNoShow);
        const [destination] = await ownerPay(tx, s.apTarget, { transferredFrom: origin!.id });
        await setStatus(tx, s.apNoShow, "done");
        await as(ids.reception);
        const [replacement] = await pay(tx, s.apNoShow);
        await as(ids.admin);
        expect(await attempt(tx, (x) => undo(x, destination!.id))).toBe("23505");
        expect((await row(tx, destination!.id))?.undoneAt).toBeNull();
        // desfazendo antes o pagamento novo, o destino pode ser desfeito e a origem volta a valer
        await undo(tx, replacement!.id);
        await undo(tx, destination!.id);
        expect(await attempt(tx, (x) => pay(x, s.apNoShow))).toBe("23505");
      });
    });

    it("controle: desfazer o destino sem outro pagamento valendo na origem a reabre", async () => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        await asOwner();
        const [origin] = await ownerPay(tx, s.apNoShow);
        const [destination] = await ownerPay(tx, s.apTarget, { transferredFrom: origin!.id });
        await setStatus(tx, s.apNoShow, "done");
        await as(ids.admin);
        const [done] = await undo(tx, destination!.id);
        expect(done?.undoneBy).toBe(ids.admin);
        // a origem voltou a valer: um novo pagamento no atendimento dela é recusado como duplicata
        expect(await attempt(tx, (x) => pay(x, s.apNoShow))).toBe("23505");
      });
    });

    it("não desfaz o destino se a origem agora é convênio (23505): reabriria um pagamento particular num atendimento de convênio", async () => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        await asOwner();
        const [origin] = await ownerPay(tx, s.apNoShow);
        const [destination] = await ownerPay(tx, s.apTarget, { transferredFrom: origin!.id });
        await setStatus(tx, s.apNoShow, "done");
        await tx
          .update(appointmentPrices)
          .set({ insuranceId: s.insuranceActive, priceCents: null })
          .where(eq(appointmentPrices.appointmentId, s.apNoShow));
        await as(ids.admin);
        expect(await attempt(tx, (x) => undo(x, destination!.id))).toBe("23505");
        expect((await row(tx, destination!.id))?.undoneAt).toBeNull();
      });
    });

    it("não desfaz o destino se a origem foi reprecificada (23505): o valor do pagamento não é mais o do atendimento", async () => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        await asOwner();
        const [origin] = await ownerPay(tx, s.apNoShow);
        const [destination] = await ownerPay(tx, s.apTarget, { transferredFrom: origin!.id });
        await setStatus(tx, s.apNoShow, "done");
        await tx
          .update(appointmentPrices)
          .set({ priceCents: PRICE_CENTS + 1 })
          .where(eq(appointmentPrices.appointmentId, s.apNoShow));
        await as(ids.admin);
        expect(await attempt(tx, (x) => undo(x, destination!.id))).toBe("23505");
        expect((await row(tx, destination!.id))?.undoneAt).toBeNull();
      });
    });

    it("o destino em si pode ser devolvido se o atendimento dele for cancelado", async () => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        await asOwner();
        const [origin] = await ownerPay(tx, s.apNoShow);
        const [destination] = await ownerPay(tx, s.apTarget, { transferredFrom: origin!.id });
        await setStatus(tx, s.apTarget, "cancelled");
        await as(ids.reception);
        const [done] = await refund(tx, destination!.id);
        expect(done?.refundedBy).toBe(ids.reception);
      });
    });
  });

  describe("os gatilhos sozinhos (numa CÓPIA temporária da tabela: sem GRANT por coluna e sem a RLS a barrar antes)", () => {
    /**
     * Cria, na sessão do teste, uma tabela TEMPORÁRIA com as mesmas colunas e linhas e liga a ela os
     * MESMOS gatilhos (as funções reais `app.appointment_payments_guard_*`), sem RLS e com todos os
     * privilégios: assim só o gatilho decide. Uma tabela temporária não pede lock em tabela
     * compartilhada (`alter table`/`create policy` na tabela real travariam as outras suítes: 55P03).
     * As funções ainda leem as tabelas reais (atendimento, valor, destino vivo).
     */
    async function sandbox(asOwner: () => Promise<void>, tx: Tx) {
      await asOwner();
      await tx.execute(sql`create temp table zz_pay (like public.appointment_payments including defaults)`);
      await tx.execute(sql`insert into zz_pay select * from public.appointment_payments`);
      await tx.execute(sql`grant select, insert, update on zz_pay to authenticated`);
      await tx.execute(sql`create trigger zz_guard_insert before insert on zz_pay for each row execute function app.appointment_payments_guard_insert()`);
      await tx.execute(sql`create trigger zz_guard_update before update on zz_pay for each row execute function app.appointment_payments_guard_update()`);
    }
    const insertRow = (tx: Tx, appointmentId: string) =>
      tx.execute(sql`insert into zz_pay (appointment_id, amount_cents, method, paid_on) values (${appointmentId}, 1, 'cash', date '2026-11-01') returning id`);
    const touch = (tx: Tx, id: string, assignments: ReturnType<typeof sql>) =>
      tx.execute(sql`update zz_pay set ${assignments} where id = ${id} returning id`);

    it.each(["professional", "professional2", "stranger", "inactive", "deleted"] as const)(
      "usuário %s não insere (42501, só pelo gatilho)",
      async (who) => {
        await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
          await sandbox(asOwner, tx);
          await as(ids[who]);
          expect(await attempt(tx, (x) => insertRow(x, s.apScheduled))).toBe("42501");
        });
      },
    );

    it.each(["admin", "reception"] as const)("%s insere pela mesma cópia (o teste acima não é só uma parede)", async (who) => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        await sandbox(asOwner, tx);
        await as(ids[who]);
        expect(await insertRow(tx, s.apScheduled)).toHaveLength(1);
      });
    });

    it.each(["professional", "professional2", "stranger", "inactive", "deleted"] as const)(
      "usuário %s não desfaz nem devolve (42501, só pelo gatilho)",
      async (who) => {
        await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
          await sandbox(asOwner, tx);
          await as(ids[who]);
          expect(await attempt(tx, (x) => touch(x, s.paymentPaid, sql`undone_at = now()`))).toBe("42501");
          expect(await attempt(tx, (x) => touch(x, s.paymentToRefund, sql`refunded_on = date '2026-11-02'`))).toBe("42501");
        });
      },
    );

    it("a recepção não desfaz (42501, só pelo gatilho), mas devolve", async () => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        await sandbox(asOwner, tx);
        await as(ids.reception);
        expect(await attempt(tx, (x) => touch(x, s.paymentPaid, sql`undone_at = now()`))).toBe("42501");
        expect(await touch(tx, s.paymentToRefund, sql`refunded_on = date '2026-11-02'`)).toHaveLength(1);
      });
    });

    it.each([
      ["id", () => sql`id = gen_random_uuid()`],
      ["appointment_id", (s: BillingSeed) => sql`appointment_id = ${s.apScheduled}`],
      ["amount_cents", () => sql`amount_cents = 1`],
      ["method", () => sql`method = 'cash'`],
      ["paid_on", () => sql`paid_on = date '2026-11-02'`],
      ["transferred_from", (s: BillingSeed) => sql`transferred_from = ${s.paymentPaid}`],
      ["created_by", (s: BillingSeed) => sql`created_by = ${s.professionalA}`],
      ["created_at", () => sql`created_at = timestamptz '2020-01-01'`],
    ])("%s é imutável (42501, só pelo gatilho)", async (_column, change) => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        await sandbox(asOwner, tx);
        await as(ids.admin);
        expect(await attempt(tx, (x) => touch(x, s.paymentToRefund, change(s)))).toBe("42501");
      });
    });

    it("pagamento já encerrado não muda de novo, mesmo para o admin (42501, só pelo gatilho)", async () => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        await sandbox(asOwner, tx);
        await as(ids.admin);
        await touch(tx, s.paymentPaid, sql`undone_at = now()`);
        expect(await attempt(tx, (x) => touch(x, s.paymentPaid, sql`undone_at = null, undone_by = null`))).toBe("42501");
        expect(await attempt(tx, (x) => touch(x, s.paymentPaid, sql`refunded_on = date '2026-11-02'`))).toBe("42501");
      });
    });

    it("a devolução datada antes do pagamento é recusada (23514, só pelo gatilho)", async () => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        await sandbox(asOwner, tx);
        await as(ids.reception);
        expect(await attempt(tx, (x) => touch(x, s.paymentToRefund, sql`refunded_on = date '2026-10-31'`))).toBe("23514");
        expect(await touch(tx, s.paymentToRefund, sql`refunded_on = date '2026-11-01'`)).toHaveLength(1);
      });
    });

    it("um UPDATE sem nenhum fim é recusado (42501, só pelo gatilho)", async () => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        await sandbox(asOwner, tx);
        await as(ids.admin);
        expect(await attempt(tx, (x) => touch(x, s.paymentToRefund, sql`undone_at = null`))).toBe("42501");
      });
    });

    it("o banco SOBRESCREVE data e autor forjados ao desfazer e ao devolver", async () => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        await sandbox(asOwner, tx);
        await as(ids.admin);
        await touch(tx, s.paymentPaid, sql`undone_at = timestamptz '2020-01-01', undone_by = ${ids.reception}`);
        await as(ids.reception);
        await touch(tx, s.paymentToRefund, sql`refunded_on = date '2026-11-02', refunded_at = timestamptz '2020-01-01', refunded_by = ${ids.admin}`);
        await asOwner();
        const [undone] = await tx.execute<{ same: boolean; by: string }>(sql`select undone_at = now() as same, undone_by as by from zz_pay where id = ${s.paymentPaid}`);
        expect(undone).toEqual({ same: true, by: ids.admin });
        const [refunded] = await tx.execute<{ same: boolean; by: string }>(sql`select refunded_at = now() as same, refunded_by as by from zz_pay where id = ${s.paymentToRefund}`);
        expect(refunded).toEqual({ same: true, by: ids.reception });
      });
    });
  });
});
