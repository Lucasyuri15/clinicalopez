"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";

import { RefundForm } from "./refund-form";
import { TransferForm } from "./transfer-form";

/** Os dois destinos do dinheiro de um pagamento "a devolver", cada um com seu formulário aberto na linha. */
export function RefundActions({ paymentId, today }: { paymentId: string; today: string }) {
  const [mode, setMode] = useState<"refund" | "transfer" | null>(null);
  const close = () => setMode(null);

  if (mode === "refund") return <RefundForm paymentId={paymentId} today={today} onDone={close} onCancel={close} />;
  if (mode === "transfer") return <TransferForm paymentId={paymentId} onDone={close} onCancel={close} />;
  return (
    <div className="flex flex-col gap-2 sm:flex-row">
      <Button type="button" className="h-11 md:h-8" onClick={() => setMode("refund")}>
        Marcar como devolvido
      </Button>
      <Button type="button" variant="outline" className="h-11 md:h-8" onClick={() => setMode("transfer")}>
        Usar em outro atendimento
      </Button>
    </div>
  );
}
