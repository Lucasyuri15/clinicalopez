import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  INSURANCE_CATALOG_CENTS,
  PARTICULAR_CATALOG_CENTS,
  PRICE_CENTS,
  seedBilling,
} from "./billing-rls-fixture";
import type { Tx } from "./client";
import { attempt, createRlsHarness, hasDb } from "./rls-harness";
import { appointmentPayments, appointmentPrices, patientPrivate, servicePrices } from "./schema";

/**
 * Trocar a forma de atendimento (Fase 5A, migração 0051): admin e recepção mudam `appointment_prices`
 * entre particular e o convênio do paciente. O banco decide tudo: o valor enviado pelo cliente é
 * IGNORADO e recalculado pelo catálogo vigente; só em atendimento vivo (nem Cancelada, nem Falta), sem
 * pagamento aberto, e só para o convênio ATIVO que está no cadastro do paciente. O profissional não
 * altera nada. Contra o Supabase DEV, só dados FICTÍCIOS, transações sempre revertidas. Dentro de cada
 * teste, monte o estado como DONO antes do primeiro `as(...)`.
 */
describe.skipIf(!hasDb)("RLS da cobrança: trocar a forma de atendimento (integração, Supabase dev)", () => {
  const harness = createRlsHarness();
  const shared = harness.shared((tx, ids) => seedBilling(tx, ids, "Billing Payer"));
  beforeAll(async () => {
    harness.connect();
    await shared.open();
  }, 60_000);
  afterAll(async () => {
    await shared.close();
    await harness.close();
  });

  /** O valor enviado (1) é de propósito diferente de qualquer valor do catálogo. */
  const switchTo = (tx: Tx, appointmentId: string, insuranceId: string | null) =>
    tx
      .update(appointmentPrices)
      .set({ insuranceId, priceCents: 1 })
      .where(eq(appointmentPrices.appointmentId, appointmentId))
      .returning({ insuranceId: appointmentPrices.insuranceId, priceCents: appointmentPrices.priceCents });
  const priceOf = async (tx: Tx, appointmentId: string) =>
    (await tx.select().from(appointmentPrices).where(eq(appointmentPrices.appointmentId, appointmentId)))[0];
  /** Pagamento aberto, inserido pelo dono (os gatilhos deixam passar quem não tem `auth.uid()`). */
  const ownerPay = (tx: Tx, appointmentId: string) =>
    tx
      .insert(appointmentPayments)
      .values({ appointmentId, amountCents: PRICE_CENTS, method: "pix", paidOn: "2026-11-01" })
      .returning({ id: appointmentPayments.id });

  describe("trocar", () => {
    it("a recepção troca particular por convênio do paciente: o valor vem do catálogo, não do cliente", async () => {
      await shared.run(async ({ tx, ids, as, seed: s }) => {
        await as(ids.reception);
        const [changed] = await switchTo(tx, s.apParticularOfInsured, s.insuranceActive);
        expect(changed).toEqual({ insuranceId: s.insuranceActive, priceCents: INSURANCE_CATALOG_CENTS });
        expect(await priceOf(tx, s.apParticularOfInsured)).toMatchObject({
          insuranceId: s.insuranceActive,
          priceCents: INSURANCE_CATALOG_CENTS,
        });
      });
    });

    it("voltar para particular recalcula pelo valor particular do catálogo (não pelo valor antigo)", async () => {
      await shared.run(async ({ tx, ids, as, seed: s }) => {
        await as(ids.reception);
        await switchTo(tx, s.apParticularOfInsured, s.insuranceActive);
        const [back] = await switchTo(tx, s.apParticularOfInsured, null);
        expect(back).toEqual({ insuranceId: null, priceCents: PARTICULAR_CATALOG_CENTS });
      });
    });

    it("o admin também troca; o valor é o do catálogo, não o que o cliente mandou", async () => {
      await shared.run(async ({ tx, ids, as, seed: s }) => {
        await as(ids.admin);
        const [changed] = await switchTo(tx, s.apParticularOfInsured, s.insuranceActive);
        expect(changed).toEqual({ insuranceId: s.insuranceActive, priceCents: INSURANCE_CATALOG_CENTS });
      });
    });

    it("convênio sem valor cadastrado fica com valor nulo", async () => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        await asOwner();
        await tx
          .update(servicePrices)
          .set({ deletedAt: new Date() })
          .where(sql`${servicePrices.insuranceId} = ${s.insuranceActive}`);
        await as(ids.reception);
        const [changed] = await switchTo(tx, s.apParticularOfInsured, s.insuranceActive);
        expect(changed).toEqual({ insuranceId: s.insuranceActive, priceCents: null });
      });
    });

    it("pagamento desfeito não impede a troca", async () => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        await asOwner();
        const [paid] = await ownerPay(tx, s.apParticularOfInsured);
        await tx
          .update(appointmentPayments)
          .set({ undoneAt: new Date(), undoneBy: ids.admin })
          .where(eq(appointmentPayments.id, paid!.id));
        await as(ids.reception);
        const [changed] = await switchTo(tx, s.apParticularOfInsured, s.insuranceActive);
        expect(changed?.priceCents).toBe(INSURANCE_CATALOG_CENTS);
      });
    });

    it("devolução e pagamento já levado adiante por uma transferência viva não impedem a troca (atendimento realizado)", async () => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        await asOwner();
        await tx.execute(sql`update public.appointments set status = 'done' where id = ${s.apParticularOfInsured}`);
        // pagamento devolvido (inserido pelo dono: o gatilho de insert deixa passar quem não tem auth.uid)
        await tx
          .insert(appointmentPayments)
          .values({
            appointmentId: s.apParticularOfInsured,
            amountCents: PRICE_CENTS,
            method: "pix",
            paidOn: "2026-11-01",
            refundedOn: "2026-11-02",
            refundedAt: new Date(),
            refundedBy: ids.admin,
          });
        // pagamento com destino de transferência vivo: deixa de valer aqui
        const [origin] = await ownerPay(tx, s.apParticularOfInsured);
        await tx
          .insert(appointmentPayments)
          .values({
            appointmentId: s.apTarget,
            amountCents: PRICE_CENTS,
            method: "pix",
            paidOn: "2026-11-01",
            transferredFrom: origin!.id,
          });
        await as(ids.reception);
        const [changed] = await switchTo(tx, s.apParticularOfInsured, s.insuranceActive);
        expect(changed).toEqual({ insuranceId: s.insuranceActive, priceCents: INSURANCE_CATALOG_CENTS });
      });
    });
  });

  describe("recusas (23514)", () => {
    it("trocar para o MESMO pagador (particular por particular, convênio pelo mesmo convênio): não reprecifica", async () => {
      await shared.run(async ({ tx, ids, as, seed: s }) => {
        await as(ids.reception);
        expect(await attempt(tx, (x) => switchTo(x, s.apScheduled, null))).toBe("23514");
        expect(await priceOf(tx, s.apScheduled)).toMatchObject({ insuranceId: null, priceCents: PRICE_CENTS });
        await switchTo(tx, s.apParticularOfInsured, s.insuranceActive);
        expect(await attempt(tx, (x) => switchTo(x, s.apParticularOfInsured, s.insuranceActive))).toBe("23514");
      });
    });

    it("com pagamento aberto no atendimento", async () => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        await asOwner();
        await ownerPay(tx, s.apParticularOfInsured);
        await as(ids.reception);
        expect(await attempt(tx, (x) => switchTo(x, s.apParticularOfInsured, s.insuranceActive))).toBe("23514");
        await as(ids.admin);
        expect(await attempt(tx, (x) => switchTo(x, s.apParticularOfInsured, null))).toBe("23514");
      });
    });

    it("atendimento cancelado (mesmo sem pagamento aberto)", async () => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        await asOwner();
        await tx
          .update(appointmentPayments)
          .set({ undoneAt: new Date(), undoneBy: ids.admin })
          .where(eq(appointmentPayments.id, s.paymentToRefund));
        await as(ids.admin);
        expect(await attempt(tx, (x) => switchTo(x, s.apCancelled, null))).toBe("23514");
      });
    });

    it("atendimento com falta", async () => {
      await shared.run(async ({ tx, ids, as, seed: s }) => {
        await as(ids.reception);
        expect(await attempt(tx, (x) => switchTo(x, s.apNoShow, null))).toBe("23514");
      });
    });

    it("convênio que não é o do paciente", async () => {
      await shared.run(async ({ tx, ids, as, seed: s }) => {
        // o paciente 1 não tem convênio no cadastro; o paciente com convênio tem o ativo, não o inativo
        await as(ids.reception);
        expect(await attempt(tx, (x) => switchTo(x, s.apScheduled, s.insuranceActive))).toBe("23514");
        expect(await attempt(tx, (x) => switchTo(x, s.apParticularOfInsured, s.insuranceInactive))).toBe("23514");
      });
    });

    it("convênio inativo, mesmo sendo o do paciente", async () => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        await asOwner();
        await tx
          .update(patientPrivate)
          .set({ insuranceId: s.insuranceInactive })
          .where(eq(patientPrivate.patientId, s.patientWithInsurance));
        await as(ids.reception);
        expect(await attempt(tx, (x) => switchTo(x, s.apParticularOfInsured, s.insuranceInactive))).toBe("23514");
      });
    });

    it("convênio removido, mesmo sendo o do paciente", async () => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        await asOwner();
        await tx.execute(sql`update public.insurances set deleted_at = now() where id = ${s.insuranceActive}`);
        await as(ids.admin);
        expect(await attempt(tx, (x) => switchTo(x, s.apParticularOfInsured, s.insuranceActive))).toBe("23514");
      });
    });

    it("particular sem valor no catálogo", async () => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        await asOwner();
        await tx.update(servicePrices).set({ deletedAt: new Date() }).where(sql`${servicePrices.insuranceId} is null`);
        await as(ids.reception);
        // apInsurance está com convênio e sem valor: voltar para particular não tem de onde tirar o valor
        expect(await attempt(tx, (x) => switchTo(x, s.apInsurance, null))).toBe("23514");
      });
    });
  });

  describe("quem não pode", () => {
    it("o profissional não altera nada (a RLS não lhe mostra a linha)", async () => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        await as(ids.professional);
        const result = await attempt(tx, async (x) => {
          const rows = await switchTo(x, s.apParticularOfInsured, null);
          if (rows.length > 0) throw new Error("o profissional alterou uma linha");
        });
        expect(result).toBeUndefined();
        await asOwner();
        expect(await priceOf(tx, s.apParticularOfInsured)).toMatchObject({ insuranceId: null, priceCents: PRICE_CENTS });
      });
    });

    it("quem não tem perfil, está inativo, removido ou em aal1 não altera nada", async () => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        for (const who of ["stranger", "inactive", "deleted"] as const) {
          await as(ids[who]);
          const result = await attempt(tx, async (x) => {
            const rows = await switchTo(x, s.apParticularOfInsured, null);
            if (rows.length > 0) throw new Error(`${who} alterou uma linha`);
          });
          expect(result).toBeUndefined();
        }
        await as(ids.reception, "aal1");
        expect(
          await attempt(tx, async (x) => {
            const rows = await switchTo(x, s.apParticularOfInsured, null);
            if (rows.length > 0) throw new Error("aal1 alterou uma linha");
          }),
        ).toBeUndefined();
        await asOwner();
        expect(await priceOf(tx, s.apParticularOfInsured)).toMatchObject({ priceCents: PRICE_CENTS });
      });
    });

    it("a identidade da linha não muda: appointment_id e created_at (privilégio de coluna, 42501)", async () => {
      await shared.run(async ({ tx, ids, as, seed: s }) => {
        await as(ids.admin);
        const change = (set: Partial<typeof appointmentPrices.$inferInsert>) => (x: Tx) =>
          x.update(appointmentPrices).set(set).where(eq(appointmentPrices.appointmentId, s.apScheduled));
        expect(await attempt(tx, change({ appointmentId: s.apConfirmed }))).toBe("42501");
        expect(await attempt(tx, change({ createdAt: new Date("2020-01-01T00:00:00Z") }))).toBe("42501");
      });
    });

    it("não há DELETE para ninguém", async () => {
      await shared.run(async ({ tx, ids, as, seed: s }) => {
        await as(ids.admin);
        expect(
          await attempt(tx, (x) => x.delete(appointmentPrices).where(eq(appointmentPrices.appointmentId, s.apScheduled))),
        ).toBe("42501");
      });
    });
  });

  describe("ordem das travas", () => {
    it("o gatilho de insert do pagamento toma a trava do atendimento ANTES de ler appointment_prices (e de appointments)", async () => {
      await shared.run(async ({ tx, asOwner }) => {
        await asOwner();
        const [row] = await tx.execute<{ def: string }>(
          sql`select pg_get_functiondef('app.appointment_payments_guard_insert()'::regprocedure) as def`,
        );
        const def = row!.def.replace(/--.*$/gm, ""); // sem os comentários
        const lock = def.indexOf("pg_advisory_xact_lock");
        expect(lock).toBeGreaterThan(-1);
        expect(def.indexOf("pg_advisory_xact_lock", lock + 1)).toBe(-1);
        expect(def.indexOf("appointment_prices")).toBeGreaterThan(lock);
        expect(def.indexOf("public.appointments")).toBeGreaterThan(lock);
      });
    });
  });

  describe("o gatilho sozinho (numa CÓPIA temporária da tabela: sem GRANT por coluna e sem a RLS a barrar antes)", () => {
    /**
     * Tabela TEMPORÁRIA com as mesmas colunas e linhas e o MESMO gatilho (a função real
     * `app.appointment_prices_guard_update`), sem RLS e com todos os privilégios: só o gatilho decide.
     * Nunca `alter table`/`create policy` na tabela real (ACCESS EXCLUSIVE travaria as outras suítes).
     */
    async function sandbox(asOwner: () => Promise<void>, tx: Tx) {
      await asOwner();
      await tx.execute(sql`create temp table zz_prices (like public.appointment_prices including defaults)`);
      await tx.execute(sql`insert into zz_prices select * from public.appointment_prices`);
      await tx.execute(sql`grant select, insert, update on zz_prices to authenticated`);
      await tx.execute(
        sql`create trigger zz_guard_update before update on zz_prices for each row execute function app.appointment_prices_guard_update()`,
      );
    }
    const touch = (tx: Tx, id: string, assignments: ReturnType<typeof sql>) =>
      tx.execute(sql`update zz_prices set ${assignments} where appointment_id = ${id} returning appointment_id`);

    it("só admin e recepção: o profissional e quem não tem perfil levam 42501", async () => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        await sandbox(asOwner, tx);
        for (const who of ["professional", "professional2", "stranger", "inactive", "deleted"] as const) {
          await as(ids[who]);
          expect(await attempt(tx, (x) => touch(x, s.apParticularOfInsured, sql`insurance_id = null, price_cents = 1`))).toBe("42501");
        }
        await as(ids.reception);
        expect(await attempt(tx, (x) => touch(x, s.apParticularOfInsured, sql`insurance_id = ${s.insuranceActive}, price_cents = 1`))).toBeUndefined();
      });
    });

    it("o mesmo pagador é recusado (23514, só pelo gatilho)", async () => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        await sandbox(asOwner, tx);
        await as(ids.reception);
        expect(await attempt(tx, (x) => touch(x, s.apScheduled, sql`insurance_id = null, price_cents = 1`))).toBe("23514");
      });
    });

    it("appointment_id e created_at são imutáveis (42501)", async () => {
      await shared.run(async ({ tx, ids, as, asOwner, seed: s }) => {
        await sandbox(asOwner, tx);
        await as(ids.admin);
        expect(await attempt(tx, (x) => touch(x, s.apScheduled, sql`appointment_id = ${s.apConfirmed}`))).toBe("42501");
        expect(await attempt(tx, (x) => touch(x, s.apScheduled, sql`created_at = timestamptz '2020-01-01'`))).toBe("42501");
      });
    });

    it("o dono do banco (sem auth.uid) não passa pelas regras de negócio", async () => {
      await shared.run(async ({ tx, asOwner, seed: s }) => {
        await sandbox(asOwner, tx);
        expect(await attempt(tx, (x) => touch(x, s.apNoShow, sql`price_cents = 1`))).toBeUndefined();
      });
    });
  });
});
