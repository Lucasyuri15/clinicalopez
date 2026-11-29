import type { Metadata } from "next";

import { FinanceTabs } from "@/components/billing/finance-tabs";
import { PendingList } from "@/components/billing/pending-list";
import { ReceivedList } from "@/components/billing/received-list";
import { RefundList } from "@/components/billing/refund-list";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { parseFinanceFilters, type FinanceTab } from "@/lib/billing/filters";
import { todayBR } from "@/lib/datetime";
import { requirePageAccess } from "@/server/auth/session";
import { listPending, listReceived, listToRefund } from "@/server/billing/finance-queries";
import { LIST_LIMIT } from "@/server/billing/shared";
import { listProfessionals } from "@/server/professionals/queries";

export const metadata: Metadata = { title: "Financeiro" };

const DESCRIPTIONS: Record<FinanceTab, string> = {
  pendentes: "Atendimentos particulares ainda sem pagamento. O período filtra pela data do atendimento.",
  devolver: "Pagamentos de atendimentos cancelados ou com falta. O período filtra pela data do atendimento.",
  recebidos: "O que entrou e o que foi devolvido. O período filtra pela data do pagamento e da devolução.",
};

export default async function FinanceiroPage(props: PageProps<"/financeiro">) {
  const user = await requirePageAccess("/financeiro");
  const actor = { userId: user.userId };
  const today = todayBR();
  const filters = parseFinanceFilters(await props.searchParams, today);

  const professionals = await listProfessionals(actor);
  // Um profissional que não existe (id da URL velho ou inventado) não filtra: o campo mostraria "Todos".
  const professionalId = professionals.some((professional) => professional.id === filters.professionalId)
    ? filters.professionalId
    : null;
  const scoped = { ...filters, professionalId };

  let rowCount = 0;
  let content;
  if (scoped.tab === "devolver") {
    const rows = await listToRefund(actor, user.role, scoped);
    rowCount = rows.length;
    content = <RefundList rows={rows} today={today} role={user.role === "admin" ? "admin" : "reception"} />;
  } else if (scoped.tab === "recebidos") {
    const { rows, totals } = await listReceived(actor, user.role, scoped);
    rowCount = rows.length;
    content = <ReceivedList rows={rows} totals={totals} />;
  } else {
    const rows = await listPending(actor, user.role, scoped);
    rowCount = rows.length;
    content = <PendingList rows={rows} />;
  }

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6">
      <header>
        <h1 className="text-2xl font-semibold md:text-3xl">Financeiro</h1>
        <p className="mt-1 text-muted-foreground">{DESCRIPTIONS[scoped.tab]}</p>
      </header>

      <FinanceTabs filters={scoped} />

      {/* Filtros por GET: só a aba, as datas e o profissional vão na URL (nunca dado de paciente). */}
      <form method="get" action="/financeiro" className="flex flex-wrap items-end gap-3">
        {scoped.tab !== "pendentes" ? <input type="hidden" name="aba" value={scoped.tab} /> : null}
        <div className="flex min-w-40 flex-1 flex-col gap-1.5 sm:flex-none">
          <label htmlFor="filter-from" className="text-sm font-medium">
            De
          </label>
          <Input id="filter-from" name="de" type="date" defaultValue={scoped.from ?? ""} />
        </div>
        <div className="flex min-w-40 flex-1 flex-col gap-1.5 sm:flex-none">
          <label htmlFor="filter-to" className="text-sm font-medium">
            Até
          </label>
          <Input id="filter-to" name="ate" type="date" defaultValue={scoped.to ?? ""} />
        </div>
        <div className="flex min-w-48 flex-1 flex-col gap-1.5 sm:flex-none">
          <label htmlFor="filter-professional" className="text-sm font-medium">
            Profissional
          </label>
          <NativeSelect id="filter-professional" name="profissional" defaultValue={professionalId ?? ""}>
            <option value="">Todos</option>
            {professionals.map((professional) => (
              <option key={professional.id} value={professional.id}>
                {professional.fullName}
              </option>
            ))}
          </NativeSelect>
        </div>
        <Button type="submit" variant="outline" className="h-11 md:h-8">
          Filtrar
        </Button>
      </form>

      {rowCount >= LIST_LIMIT ? (
        <p role="status" className="rounded-lg border border-border bg-muted/40 p-3 text-sm">
          {scoped.tab === "recebidos"
            ? `Só os primeiros ${LIST_LIMIT} pagamentos são listados; os totais somam o período inteiro. Use os filtros.`
            : scoped.tab === "pendentes"
              ? `Só os primeiros ${LIST_LIMIT} registros são mostrados e o total soma apenas eles. Use os filtros.`
              : `Só os primeiros ${LIST_LIMIT} registros são mostrados. Use os filtros.`}
        </p>
      ) : null}

      {content}
    </div>
  );
}
