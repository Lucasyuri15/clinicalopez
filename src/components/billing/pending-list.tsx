import { Card, CardContent } from "@/components/ui/card";
import { formatBRL } from "@/lib/money";
import type { PendingRow } from "@/server/billing/finance-queries";

import { FinanceRow } from "./finance-row";

function Group({ id, title, rows, total }: { id: string; title: string; rows: PendingRow[]; total?: number }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id={id} className="text-lg font-semibold">
          {title}
        </h2>
        {total !== undefined ? <p className="text-sm font-medium tabular-nums">Total a receber: {formatBRL(total)}</p> : null}
      </div>
      <ul className="flex flex-col gap-3">
        {rows.map((row) => (
          <li key={row.appointmentId}>
            <FinanceRow line={row} amountCents={row.priceCents} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Particular sem pagamento: o que já foi realizado é dívida (e soma); o agendado ainda pode ser pago adiantado. */
export function PendingList({ rows }: { rows: PendingRow[] }) {
  if (rows.length === 0) {
    return (
      <Card>
        <CardContent className="py-6 text-muted-foreground">Nenhum atendimento pendente.</CardContent>
      </Card>
    );
  }
  const done = rows.filter((row) => row.due);
  const scheduled = rows.filter((row) => !row.due);
  const doneTotal = done.reduce((sum, row) => sum + row.priceCents, 0);
  return (
    <div className="flex flex-col gap-8">
      {done.length > 0 ? (
        <Group id="pending-done" title="Atendimentos realizados sem pagamento" rows={done} total={doneTotal} />
      ) : null}
      {scheduled.length > 0 ? <Group id="pending-scheduled" title="Agendados ainda não pagos" rows={scheduled} /> : null}
    </div>
  );
}
