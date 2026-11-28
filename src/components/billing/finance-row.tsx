import Link from "next/link";
import type { ReactNode } from "react";

import { Card, CardContent } from "@/components/ui/card";
import { formatDateBR, formatTimeBR } from "@/lib/datetime";
import { formatBRL } from "@/lib/money";
import type { PendingRow, ReceivedRow, RefundRow } from "@/server/billing/finance-queries";

type Line = PendingRow | RefundRow | ReceivedRow;

/** Data de calendário ("AAAA-MM-DD") para exibição: meio-dia evita virar o dia em Brasília. */
export const calendarDate = (date: string) => formatDateBR(new Date(`${date}T15:00:00Z`));

/** Uma linha das listas de Financeiro: quem, o quê e quando, com o valor à direita e o resto embaixo. */
export function FinanceRow({
  line,
  amountCents,
  details,
  children,
}: {
  line: Line;
  amountCents: number;
  details?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <Card>
      <CardContent className="flex flex-col gap-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-1">
            {line.patientName ? (
              <Link href={`/pacientes/${line.patientId}`} className="font-medium underline-offset-4 hover:underline">
                {line.patientName}
              </Link>
            ) : (
              <span className="font-medium">—</span>
            )}
            <p className="text-sm">
              {line.serviceName} · {line.professionalName}
            </p>
            <p className="text-sm text-muted-foreground">
              Atendimento em {formatDateBR(line.startsAt)}, {formatTimeBR(line.startsAt)}
            </p>
            {details}
          </div>
          <p className="shrink-0 font-semibold tabular-nums">{formatBRL(amountCents)}</p>
        </div>
        {children}
      </CardContent>
    </Card>
  );
}
