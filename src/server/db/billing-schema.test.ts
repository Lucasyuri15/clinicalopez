import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { assertMigrationTarget } from "./migration-guard";

/**
 * Forma do schema da cobrança (Fase 5A) no Supabase DEV: só leituras do catálogo (information_schema e
 * pg_indexes), com a conexão do dono. As regras de acesso estão nos testes de RLS e de gatilho.
 */
const hasDb = Boolean(process.env.DIRECT_URL && process.env.DATABASE_URL);

describe.skipIf(!hasDb)("schema da cobrança (integração, Supabase dev)", () => {
  let owner: ReturnType<typeof postgres>;

  beforeAll(() => {
    assertMigrationTarget(process.env.DIRECT_URL ?? "", process.env.MIGRATION_PROJECT_REF);
    owner = postgres(process.env.DIRECT_URL ?? "", { prepare: false, max: 1 });
  });

  afterAll(async () => {
    await owner?.end({ timeout: 5 });
  });

  it("cria a tabela appointment_payments com RLS ligada", async () => {
    const rows = await owner`
      select c.relrowsecurity as rls
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = 'appointment_payments'`;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.rls).toBe(true);
  });

  it("tem as colunas esperadas", async () => {
    const rows = await owner`
      select column_name from information_schema.columns
      where table_schema = 'public' and table_name = 'appointment_payments'`;
    const names = rows.map((r) => r.column_name as string).sort();
    expect(names).toEqual(
      [
        "amount_cents",
        "appointment_id",
        "created_at",
        "created_by",
        "id",
        "method",
        "paid_on",
        "refunded_at",
        "refunded_by",
        "refunded_on",
        "transferred_from",
        "undone_at",
        "undone_by",
      ].sort(),
    );
  });

  it("tem o índice único de transferência, o de atendimento e o de data (sem índice único de pagamento aberto)", async () => {
    const rows = await owner`
      select indexname, indexdef from pg_indexes
      where schemaname = 'public' and tablename = 'appointment_payments'`;
    const byName = new Map(rows.map((r) => [r.indexname as string, r.indexdef as string]));

    // "um pagamento valendo por atendimento" é do gatilho de insert (0047), não de índice único
    expect(byName.has("appointment_payments_open_uq")).toBe(false);
    const byAppointment = byName.get("appointment_payments_appointment_idx") ?? "";
    expect(byAppointment).toMatch(/\(appointment_id\)/);
    expect(byAppointment).not.toMatch(/UNIQUE/);

    const transfer = byName.get("appointment_payments_transfer_uq") ?? "";
    expect(transfer).toMatch(/UNIQUE INDEX/);
    expect(transfer).toMatch(/\(transferred_from\)/);
    expect(transfer).toMatch(/transferred_from IS NOT NULL/);
    expect(transfer).toMatch(/undone_at IS NULL/);

    expect(byName.get("appointment_payments_paid_on_idx") ?? "").toMatch(/\(paid_on\)/);
  });

  it("deixa price_cents de appointment_prices aceitar nulo (convênio sem valor)", async () => {
    const rows = await owner`
      select is_nullable from information_schema.columns
      where table_schema = 'public' and table_name = 'appointment_prices' and column_name = 'price_cents'`;
    expect(rows[0]?.is_nullable).toBe("YES");
  });

  it("exige valor em atendimento particular (CHECK)", async () => {
    const rows = await owner`
      select 1 from pg_constraint
      where conname = 'appointment_prices_particular_price_check' and contype = 'c'`;
    expect(rows).toHaveLength(1);
  });
});
