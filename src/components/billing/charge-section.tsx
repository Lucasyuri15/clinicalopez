"use client";

import { useState } from "react";

import { FormErrorBox, useFormAction } from "@/components/agenda/form-action";
import { Button } from "@/components/ui/button";
import { chargeFormText, chargeHistoryNotes, chargeValueText, situationText } from "@/lib/billing/charge-text";
import type { AppointmentStatus } from "@/lib/appointments/status";
import { undoPaymentAction } from "@/server/billing/actions";
import type { Charge } from "@/server/billing/queries";

import { PayerSwitch } from "./payer-switch";
import { PaymentForm } from "./payment-form";
import { RefundForm } from "./refund-form";
import { SituationBadge } from "./situation-badge";
import { TransferForm } from "./transfer-form";

type Props = {
  charge: Charge;
  /** Só a equipe tem cobrança: o profissional nunca monta este componente. */
  role: "admin" | "reception";
  /** Hoje em Brasília ("AAAA-MM-DD"), calculado no servidor. */
  today: string;
  patientId: string;
  serviceId: string;
  /** Situação do atendimento: um atendimento cancelado ou com falta não troca de forma. */
  status: AppointmentStatus;
};

type Mode = "idle" | "pay" | "payer" | "undo" | "refund" | "transfer";

/**
 * Cobrança do atendimento na gaveta da agenda (só a equipe): forma, valor, situação, as ações que o papel
 * pode fazer e um histórico curto. A tela só decide o que MOSTRAR; as barreiras são as ações do servidor,
 * os gatilhos e a RLS. Depois de gravar, a página é revalidada e a gaveta mostra a situação nova.
 */
export function ChargeSection({ charge, role, today, patientId, serviceId, status }: Props) {
  const [mode, setMode] = useState<Mode>("idle");
  const { payer, situation, history } = charge;
  // Atendimento antigo, sem linha de valor: não há cobrança.
  if (!payer) return null;

  const text = situationText(situation, history, charge.appointmentId);
  const notes = chargeHistoryNotes(history);
  const idle = () => setMode("idle");

  return (
    <section aria-labelledby={`charge-${charge.appointmentId}`} className="flex flex-col gap-3 rounded-lg border border-border p-3">
      <h3 id={`charge-${charge.appointmentId}`} className="text-sm font-semibold">
        Cobrança
      </h3>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
        <dt className="text-muted-foreground">Forma</dt>
        <dd>{chargeFormText(payer)}</dd>
        <dt className="text-muted-foreground">Valor</dt>
        <dd>{chargeValueText(payer)}</dd>
        {situation.kind !== "insurance" ? (
          <>
            <dt className="text-muted-foreground">Situação</dt>
            <dd>
              <SituationBadge situation={situation} text={text ?? "Sem cobrança"} />
            </dd>
          </>
        ) : null}
      </dl>

      {mode === "idle" ? (
        <Actions situation={situation} role={role} canChangePayer={status !== "cancelled" && status !== "no_show"} onPick={setMode} />
      ) : mode === "pay" ? (
        <PaymentForm appointmentId={charge.appointmentId} today={today} onDone={idle} onCancel={idle} />
      ) : mode === "payer" ? (
        <PayerSwitch
          appointmentId={charge.appointmentId}
          to={situation.kind === "insurance" ? "particular" : "insurance"}
          patientId={patientId}
          serviceId={serviceId}
          onDone={idle}
          onCancel={idle}
        />
      ) : mode === "undo" && situation.kind === "paid" ? (
        <UndoForm paymentId={situation.payment.id} onDone={idle} onCancel={idle} />
      ) : mode === "refund" && situation.kind === "to-refund" ? (
        <RefundForm paymentId={situation.payment.id} today={today} onDone={idle} onCancel={idle} />
      ) : mode === "transfer" && situation.kind === "to-refund" ? (
        <TransferForm paymentId={situation.payment.id} onDone={idle} onCancel={idle} />
      ) : null}

      {notes.length > 0 ? (
        <ul className="flex flex-col gap-1 border-t border-border pt-2 text-xs text-muted-foreground">
          {notes.map((note) => (
            <li key={note.id} className="break-words">
              {note.text}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function Actions({
  situation,
  role,
  canChangePayer,
  onPick,
}: {
  situation: Charge["situation"];
  role: Props["role"];
  /** Atendimento aberto (nem cancelado nem com falta). Com pagamento valendo a situação já não é pendente nem convênio. */
  canChangePayer: boolean;
  onPick: (mode: Mode) => void;
}) {
  const buttons: { mode: Mode; label: string; variant: "default" | "outline" | "destructive" }[] = [];
  if (situation.kind === "pending") {
    buttons.push({ mode: "pay", label: "Registrar pagamento", variant: "default" });
  } else if (situation.kind === "paid" && role === "admin") {
    buttons.push({ mode: "undo", label: "Desfazer pagamento", variant: "destructive" });
  } else if (situation.kind === "to-refund") {
    buttons.push({ mode: "refund", label: "Marcar como devolvido", variant: "default" });
    buttons.push({ mode: "transfer", label: "Usar em outro atendimento", variant: "outline" });
  }
  if (canChangePayer && (situation.kind === "pending" || situation.kind === "insurance")) {
    buttons.push({ mode: "payer", label: "Trocar forma", variant: "outline" });
  }
  if (buttons.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      {buttons.map((button) => (
        <Button key={button.mode} type="button" variant={button.variant} className="h-11" onClick={() => onPick(button.mode)}>
          {button.label}
        </Button>
      ))}
    </div>
  );
}

/** Desfazer (só admin): a confirmação diz o que acontece com o registro; o servidor confere o papel de novo. */
function UndoForm({ paymentId, onDone, onCancel }: { paymentId: string; onDone: () => void; onCancel: () => void }) {
  const { state, formAction, pending, errorRef } = useFormAction(undoPaymentAction, onDone);
  return (
    <form action={formAction} className="flex flex-col gap-3" noValidate>
      <input type="hidden" name="paymentId" value={paymentId} />
      <FormErrorBox state={state} errorRef={errorRef} />
      <p className="text-sm">O pagamento ficará no histórico como desfeito.</p>
      <div className="flex flex-col gap-2">
        <Button type="submit" variant="destructive" className="h-11" disabled={pending}>
          {pending ? "Desfazendo…" : "Confirmar"}
        </Button>
        <Button type="button" variant="outline" className="h-11" onClick={onCancel} disabled={pending}>
          Voltar
        </Button>
      </div>
    </form>
  );
}
