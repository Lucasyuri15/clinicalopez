"use client";

import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";

import { RefundForm } from "./refund-form";
import { TransferForm } from "./transfer-form";
import { UndoForm } from "./undo-form";

type Mode = "refund" | "transfer" | "undo";

const TITLES: Record<Mode, string> = {
  refund: "Marcar como devolvido",
  transfer: "Usar em outro atendimento",
  undo: "Desfazer pagamento",
};

/**
 * Os destinos do dinheiro de um pagamento "a devolver" (devolver, usar em outro atendimento e, só para o
 * admin, desfazer o pagamento lançado por engano), cada um com seu formulário aberto na linha.
 * Abrir troca o botão pelo formulário (o botão some do DOM): o foco vai para o painel e, ao fechar, volta
 * ao botão que abriu, para quem usa teclado ou leitor de tela não recomeçar do topo de uma lista longa.
 */
export function RefundActions({
  paymentId,
  paidOn,
  today,
  role,
}: {
  paymentId: string;
  paidOn: string;
  today: string;
  role: "admin" | "reception";
}) {
  const [mode, setMode] = useState<Mode | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const buttonRefs = useRef<Record<Mode, HTMLButtonElement | null>>({ refund: null, transfer: null, undo: null });
  const opener = useRef<Mode | null>(null);

  useEffect(() => {
    if (mode !== null) {
      panelRef.current?.focus();
    } else if (opener.current !== null) {
      buttonRefs.current[opener.current]?.focus();
      opener.current = null;
    }
  }, [mode]);

  const open = (next: Mode) => {
    opener.current = next;
    setMode(next);
  };
  const close = () => setMode(null);

  if (mode !== null) {
    return (
      <div ref={panelRef} tabIndex={-1} role="group" aria-label={TITLES[mode]} className="rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring">
        {mode === "refund" ? (
          <RefundForm paymentId={paymentId} paidOn={paidOn} today={today} onDone={close} onCancel={close} />
        ) : mode === "transfer" ? (
          <TransferForm paymentId={paymentId} onDone={close} onCancel={close} />
        ) : (
          <UndoForm paymentId={paymentId} onDone={close} onCancel={close} />
        )}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
      <Button
        type="button"
        className="h-11 md:h-8"
        ref={(node) => {
          buttonRefs.current.refund = node;
        }}
        onClick={() => open("refund")}
      >
        {TITLES.refund}
      </Button>
      <Button
        type="button"
        variant="outline"
        className="h-11 md:h-8"
        ref={(node) => {
          buttonRefs.current.transfer = node;
        }}
        onClick={() => open("transfer")}
      >
        {TITLES.transfer}
      </Button>
      {role === "admin" ? (
        <Button
          type="button"
          variant="destructive"
          className="h-11 md:h-8"
          ref={(node) => {
            buttonRefs.current.undo = node;
          }}
          onClick={() => open("undo")}
        >
          {TITLES.undo}
        </Button>
      ) : null}
    </div>
  );
}
