import { Card, CardContent } from "@/components/ui/card";
import { PAYMENT_METHOD_LABELS } from "@/lib/billing/methods";
import type { RefundRow } from "@/server/billing/finance-queries";

import { calendarDate, FinanceRow } from "./finance-row";
import { RefundActions } from "./refund-actions";

/** Pagamento aberto de atendimento cancelado ou com falta: o dinheiro precisa ser devolvido ou reaproveitado. */
export function RefundList({ rows, today, role }: { rows: RefundRow[]; today: string; role: "admin" | "reception" }) {
  if (rows.length === 0) {
    return (
      <Card>
        <CardContent className="py-6 text-muted-foreground">Nada a devolver.</CardContent>
      </Card>
    );
  }
  return (
    <ul className="flex flex-col gap-3">
      {rows.map((row) => (
        <li key={row.paymentId}>
          <FinanceRow
            line={row}
            amountCents={row.amountCents}
            details={
              <>
                <p className="text-sm">{row.status === "cancelled" ? "Atendimento cancelado" : "Paciente faltou"}</p>
                <p className="text-sm text-muted-foreground">
                  Pago em {calendarDate(row.paidOn)} · {PAYMENT_METHOD_LABELS[row.method]}
                </p>
              </>
            }
          >
            <RefundActions paymentId={row.paymentId} paidOn={row.paidOn} today={today} role={role} />
          </FinanceRow>
        </li>
      ))}
    </ul>
  );
}
