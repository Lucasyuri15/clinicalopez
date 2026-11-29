import { describe, expect, it } from "vitest";

import { financeHref, parseFinanceFilters, type FinanceFilters } from "./filters";

const TODAY = "2031-07-10";
const ID = "3f2c1b1e-5d7a-4c55-9d5e-1a2b3c4d5e6f";

describe("parseFinanceFilters", () => {
  it("padrão: aba pendentes, sem período e sem profissional", () => {
    expect(parseFinanceFilters({}, TODAY)).toEqual({ tab: "pendentes", from: null, to: null, professionalId: null });
  });

  it("recebidos sem período: o mês de hoje", () => {
    expect(parseFinanceFilters({ aba: "recebidos" }, TODAY)).toEqual({
      tab: "recebidos",
      from: "2031-07-01",
      to: "2031-07-31",
      professionalId: null,
    });
  });

  it("recebidos em fevereiro de ano bissexto e em dezembro", () => {
    expect(parseFinanceFilters({ aba: "recebidos" }, "2032-02-10")).toMatchObject({
      from: "2032-02-01",
      to: "2032-02-29",
    });
    expect(parseFinanceFilters({ aba: "recebidos" }, "2031-12-31")).toMatchObject({
      from: "2031-12-01",
      to: "2031-12-31",
    });
  });

  it("recebidos com período informado mantém o período", () => {
    expect(parseFinanceFilters({ aba: "recebidos", de: "2031-06-01", ate: "2031-06-15" }, TODAY)).toMatchObject({
      from: "2031-06-01",
      to: "2031-06-15",
    });
  });

  it("devolver sem período: sem corte; pendentes com período parcial: usa o que veio", () => {
    expect(parseFinanceFilters({ aba: "devolver" }, TODAY)).toEqual({
      tab: "devolver",
      from: null,
      to: null,
      professionalId: null,
    });
    expect(parseFinanceFilters({ aba: "pendentes", de: "2031-07-01" }, TODAY)).toMatchObject({
      from: "2031-07-01",
      to: null,
    });
  });

  it("aba desconhecida cai em pendentes", () => {
    expect(parseFinanceFilters({ aba: "xyz" }, TODAY).tab).toBe("pendentes");
  });

  it("data inválida cai no padrão", () => {
    expect(parseFinanceFilters({ aba: "pendentes", de: "2031-02-30", ate: "abc" }, TODAY)).toMatchObject({
      from: null,
      to: null,
    });
    expect(parseFinanceFilters({ aba: "recebidos", de: "2031-02-30" }, TODAY)).toMatchObject({
      from: "2031-07-01",
      to: "2031-07-31",
    });
  });

  it("período invertido é desvirado", () => {
    expect(parseFinanceFilters({ aba: "pendentes", de: "2031-07-20", ate: "2031-07-01" }, TODAY)).toMatchObject({
      from: "2031-07-01",
      to: "2031-07-20",
    });
  });

  it("profissional válido é aceito (minúsculo); inválido cai no padrão", () => {
    expect(parseFinanceFilters({ profissional: ID.toUpperCase() }, TODAY).professionalId).toBe(ID);
    expect(parseFinanceFilters({ profissional: "nao-e-id" }, TODAY).professionalId).toBeNull();
  });

  it("parâmetro repetido vale o primeiro", () => {
    expect(parseFinanceFilters({ aba: ["devolver", "recebidos"] }, TODAY).tab).toBe("devolver");
  });
});

describe("financeHref", () => {
  it("padrão: só a rota", () => {
    expect(financeHref(parseFinanceFilters({}, TODAY))).toBe("/financeiro");
  });

  it("vai e volta", () => {
    const cases: FinanceFilters[] = [
      { tab: "pendentes", from: null, to: null, professionalId: null },
      { tab: "devolver", from: "2031-07-01", to: null, professionalId: ID },
      { tab: "recebidos", from: "2031-07-01", to: "2031-07-31", professionalId: null },
      { tab: "recebidos", from: "2031-06-01", to: "2031-06-15", professionalId: ID },
    ];
    for (const filters of cases) {
      const query = Object.fromEntries(new URL(financeHref(filters), "http://x").searchParams);
      expect(parseFinanceFilters(query, TODAY)).toEqual(filters);
    }
  });

  it("só ids de profissional e datas na URL", () => {
    const href = financeHref({ tab: "devolver", from: null, to: null, professionalId: ID });
    expect(href).toBe(`/financeiro?aba=devolver&profissional=${ID}`);
  });
});
