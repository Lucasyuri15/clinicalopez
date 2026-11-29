import { z } from "zod";

import { addDaysToDate, isRealDate } from "@/lib/datetime";

/**
 * Filtros da tela /financeiro, na URL. Valor inválido volta ao padrão; parâmetro repetido vale o
 * primeiro. Só entram na URL a aba, datas e o id do profissional: NUNCA dado de paciente.
 * Padrões: aba "pendentes"; "recebidos" sem período usa o mês de hoje; "pendentes" e "devolver"
 * sem período não têm corte.
 */
export const FINANCE_TABS = ["pendentes", "devolver", "recebidos"] as const;
export type FinanceTab = (typeof FINANCE_TABS)[number];

const first = (value: string | string[] | undefined): string => (Array.isArray(value) ? (value[0] ?? "") : (value ?? ""));

const dateOrNull = (value: string | string[] | undefined): string | null => {
  const text = first(value).trim();
  return isRealDate(text) ? text : null;
};

/** Primeiro e último dia do mês de `today`. */
function monthOf(today: string): { from: string; to: string } {
  const from = `${today.slice(0, 7)}-01`;
  const next = addDaysToDate(from, 31).slice(0, 7);
  return { from, to: addDaysToDate(`${next}-01`, -1) };
}

export function parseFinanceFilters(params: Record<string, string | string[] | undefined>, today: string) {
  const rawTab = first(params.aba).trim();
  const tab: FinanceTab = (FINANCE_TABS as readonly string[]).includes(rawTab) ? (rawTab as FinanceTab) : "pendentes";

  let from = dateOrNull(params.de);
  let to = dateOrNull(params.ate);
  if (tab === "recebidos") {
    const month = monthOf(today);
    from ??= month.from;
    to ??= month.to;
  }
  if (from !== null && to !== null && from > to) [from, to] = [to, from];

  const rawProfessional = first(params.profissional).trim().toLowerCase();
  const professionalId = z.guid().safeParse(rawProfessional).success ? rawProfessional : null;

  return { tab, from, to, professionalId };
}

export type FinanceFilters = ReturnType<typeof parseFinanceFilters>;

/** O endereço da tela para um conjunto de filtros (só o que foge do padrão da aba). */
export function financeHref(filters: FinanceFilters): string {
  const query = new URLSearchParams();
  if (filters.tab !== "pendentes") query.set("aba", filters.tab);
  if (filters.from) query.set("de", filters.from);
  if (filters.to) query.set("ate", filters.to);
  if (filters.professionalId) query.set("profissional", filters.professionalId);
  const text = query.toString();
  return text === "" ? "/financeiro" : `/financeiro?${text}`;
}
