import { inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { seedBilling } from "./billing-rls-fixture";
import type { Tx } from "./client";
import { createRlsHarness, hasDb } from "./rls-harness";
import { appointmentPayments, appointmentPrices } from "./schema";

const sorted = <T extends string | number>(list: T[]) => [...list].sort();

/**
 * RLS da cobrança (Fase 5A), parte 1: LEITURA e catálogo de `appointment_payments`, contra o Supabase
 * DEV, só dados FICTÍCIOS, transações sempre revertidas:
 *  - admin e recepção leem os pagamentos;
 *  - o PROFISSIONAL não lê nada (nem pagamento nem o valor copiado do atendimento: ele nunca sabe que há
 *    cobrança); sem perfil, inativo, removido e `aal1` também não leem;
 *  - `anon` e `service_role` sem acesso de escrita; sem DELETE para ninguém; `aal2` RESTRICTIVE.
 * A escrita e os gatilhos estão em `billing-rls-write.test.ts`.
 */
describe.skipIf(!hasDb)("RLS da cobrança: leitura e catálogo (integração, Supabase dev)", () => {
  const harness = createRlsHarness();
  const shared = harness.shared((tx, ids) => seedBilling(tx, ids, "Billing RLS"));
  beforeAll(async () => {
    harness.connect();
    await shared.open();
  }, 60_000);
  afterAll(async () => {
    await shared.close();
    await harness.close();
  });

  const seenPayments = async (tx: Tx, all: string[]) =>
    sorted(
      (await tx.select({ id: appointmentPayments.id }).from(appointmentPayments).where(inArray(appointmentPayments.id, all))).map(
        (r) => r.id,
      ),
    );

  it.each(["admin", "reception"] as const)("%s lê os pagamentos", async (who) => {
    await shared.run(async ({ tx, ids, as, seed: s }) => {
      await as(ids[who]);
      expect(await seenPayments(tx, s.allPayments)).toEqual(sorted(s.allPayments));
    });
  });

  it("o profissional lê zero pagamentos e zero valores de atendimento", async () => {
    await shared.run(async ({ tx, ids, as, seed: s }) => {
      await as(ids.professional);
      expect(await seenPayments(tx, s.allPayments)).toEqual([]);
      const prices = await tx.select({ id: appointmentPrices.appointmentId }).from(appointmentPrices).where(inArray(appointmentPrices.appointmentId, [s.apScheduled, s.apDone]));
      expect(prices).toEqual([]);
      await as(ids.professional2);
      expect(await seenPayments(tx, s.allPayments)).toEqual([]);
    });
  });

  it.each(["stranger", "inactive", "deleted"] as const)("usuário %s não lê pagamento", async (who) => {
    await shared.run(async ({ tx, ids, as, seed: s }) => {
      await as(ids[who]);
      expect(await seenPayments(tx, s.allPayments)).toEqual([]);
    });
  });

  it("com 2FA incompleto (aal1) ninguém lê pagamento, nem o admin", async () => {
    await shared.run(async ({ tx, ids, as, seed: s }) => {
      await as(ids.admin, "aal1");
      expect(await seenPayments(tx, s.allPayments)).toEqual([]);
      await as(ids.reception, "aal1");
      expect(await seenPayments(tx, s.allPayments)).toEqual([]);
    });
  });

  it("os privilégios da tabela: sem DELETE/TRUNCATE para ninguém, anon e PUBLIC sem nada, UPDATE só nas colunas de fim", async () => {
    await shared.run(async ({ tx, asOwner }) => {
      await asOwner();
      const privilege = async (role: string, priv: string) =>
        (await tx.execute<{ ok: boolean }>(sql`select has_table_privilege(${role}, 'public.appointment_payments', ${priv}) as ok`))[0]?.ok;
      for (const role of ["authenticated", "anon", "service_role"]) {
        expect(await privilege(role, "DELETE"), `DELETE de ${role}`).toBe(false);
        expect(await privilege(role, "TRUNCATE"), `TRUNCATE de ${role}`).toBe(false);
      }
      expect(await privilege("anon", "SELECT")).toBe(false);
      expect(await privilege("anon", "INSERT")).toBe(false);
      expect(await privilege("service_role", "INSERT")).toBe(false);
      expect(await privilege("service_role", "UPDATE")).toBe(false);
      expect(await privilege("authenticated", "SELECT")).toBe(true);
      expect(await privilege("authenticated", "INSERT")).toBe(true);
      // UPDATE da tabela inteira não existe: só por coluna
      expect(await privilege("authenticated", "UPDATE")).toBe(false);
      const columns = await tx.execute<{ column_name: string }>(
        sql`select column_name from information_schema.column_privileges
            where table_schema = 'public' and table_name = 'appointment_payments'
              and grantee = 'authenticated' and privilege_type = 'UPDATE' order by column_name`,
      );
      expect(columns.map((c) => c.column_name)).toEqual(["refunded_at", "refunded_by", "refunded_on", "undone_at", "undone_by"]);
    });
  });

  it("as políticas: só admin/recepção; a do aal2 é RESTRICTIVE; nenhuma para o profissional", async () => {
    await shared.run(async ({ tx, asOwner }) => {
      await asOwner();
      const rows = await tx.execute<{ policyname: string; permissive: string; cmd: string; roles: string }>(
        sql`select policyname, permissive, cmd, roles::text as roles from pg_policies
            where schemaname = 'public' and tablename = 'appointment_payments' order by policyname`,
      );
      expect(rows.map((r) => [r.policyname, r.permissive, r.cmd])).toEqual([
        ["appointment_payments_insert_staff", "PERMISSIVE", "INSERT"],
        ["appointment_payments_require_aal2", "RESTRICTIVE", "ALL"],
        ["appointment_payments_select_staff", "PERMISSIVE", "SELECT"],
        ["appointment_payments_update_staff", "PERMISSIVE", "UPDATE"],
      ]);
      for (const row of rows) expect(row.roles).toBe("{authenticated}");
    });
  });
});
