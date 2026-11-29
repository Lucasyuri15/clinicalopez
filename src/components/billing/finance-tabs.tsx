import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import { financeHref, type FinanceFilters, type FinanceTab } from "@/lib/billing/filters";
import { cn } from "@/lib/utils";

const TABS: { tab: FinanceTab; label: string }[] = [
  { tab: "pendentes", label: "Pendentes" },
  { tab: "devolver", label: "A devolver" },
  { tab: "recebidos", label: "Recebidos" },
];

/**
 * Abas como links (a aba vai na URL). Trocar de aba leva só o profissional: as datas têm padrão
 * diferente em cada aba (Recebidos usa o mês de hoje, as outras não têm corte).
 */
export function FinanceTabs({ filters }: { filters: FinanceFilters }) {
  return (
    <nav aria-label="Seções do financeiro" className="flex flex-wrap gap-2">
      {TABS.map(({ tab, label }) => {
        const active = filters.tab === tab;
        return (
          <Link
            key={tab}
            href={financeHref({ tab, from: null, to: null, professionalId: filters.professionalId })}
            aria-current={active ? "page" : undefined}
            className={cn(buttonVariants({ variant: active ? "default" : "outline", size: "sm" }), "h-10 md:h-7")}
          >
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
