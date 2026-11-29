import { Card, CardContent } from "@/components/ui/card";
import { PAYMENT_METHODS, PAYMENT_METHOD_LABELS } from "@/lib/billing/methods";
import type { receivedTotals } from "@/lib/billing/situation";
import { formatBRL } from "@/lib/money";
import type { ReceivedRow } from "@/server/billing/finance-queries";

import { calendarDate, FinanceRow } from "./finance-row";

type Totals = ReturnType<typeof receivedTotals>;

/** Recebidos no período: resumo do caixa (entrou, devolvido, líquido, por forma) e depois cada pagamento. */
export function ReceivedList({ rows, totals }: { rows: ReceivedRow[]; totals: Totals }) {
  return (
    <div className="flex flex-col gap-6">
      <section aria-labelledby="received-summary" className="flex flex-col gap-3">
        <h2 id="received-summary" className="sr-only">
          Resumo do período
        </h2>
        <p className="text-lg font-semibold tabular-nums">
          {`Entrou ${formatBRL(totals.inCents)} · Devolvido ${formatBRL(totals.refundedCents)} · Líquido ${formatBRL(totals.netCents)}`}
        </p>
        <ul aria-label="Entrou por forma de pagamento" className="grid grid-cols-1 gap-x-8 gap-y-1 text-sm sm:grid-cols-2">
          {PAYMENT_METHODS.map((method) => (
            <li key={method} className="flex justify-between gap-3 border-b border-border py-1">
              <span>{PAYMENT_METHOD_LABELS[method]}</span>
              <span className="tabular-nums">{formatBRL(totals.byMethod[method])}</span>
            </li>
          ))}
        </ul>
      </section>

      {rows.length === 0 ? (
        <Card>
          <CardContent className="py-6 text-muted-foreground">Nenhum pagamento no período.</CardContent>
        </Card>
      ) : (
        <ul className="flex flex-col gap-3">
          {rows.map((row) => (
            <li key={row.paymentId}>
              <FinanceRow
                line={row}
                amountCents={row.amountCents}
                details={
                  <>
                    <p className="text-sm">
                      Pago em {calendarDate(row.paidOn)} · {PAYMENT_METHOD_LABELS[row.method]}
                    </p>
                    {row.refundedOn ? (
                      <p className="text-sm text-muted-foreground">Devolvido em {calendarDate(row.refundedOn)}</p>
                    ) : null}
                    {row.transferred ? <p className="text-sm text-muted-foreground">Valor vindo de outro atendimento</p> : null}
                  </>
                }
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
