"use client";

import { useEffect, useState } from "react";

import { FormErrorBox, useFormAction } from "@/components/agenda/form-action";
import { Button } from "@/components/ui/button";
import { formatDateBR, formatTimeBR } from "@/lib/datetime";
import { transferPaymentAction, transferTargetsAction, type TransferTargetOption } from "@/server/billing/actions";

type Props = {
  paymentId: string;
  onDone: () => void;
  /** Sem isto o botão "Voltar" não aparece (uso numa lista, sem painel para fechar). */
  onCancel?: () => void;
};

type Loaded = { status: "loading" } | { status: "error" } | { status: "ready"; targets: TransferTargetOption[] };

const optionText = (target: TransferTargetOption) =>
  `${formatDateBR(target.startsAt).slice(0, 5)} ${formatTimeBR(target.startsAt)} · ${target.serviceName} · ${target.professionalName}`;

/**
 * Usar o dinheiro de um pagamento "a devolver" em outro atendimento do MESMO paciente. Os destinos vêm do
 * servidor sob demanda (já filtrados: mesmo paciente, particular, mesmo valor, sem pagamento) e o servidor
 * confere de novo ao gravar. Independe da gaveta do atendimento.
 */
export function TransferForm({ paymentId, onDone, onCancel }: Props) {
  const [loaded, setLoaded] = useState<Loaded>({ status: "loading" });
  const { state, formAction, pending, errorRef } = useFormAction(transferPaymentAction, onDone);

  useEffect(() => {
    let current = true;
    transferTargetsAction(paymentId).then(
      (targets) => {
        if (current) setLoaded(targets ? { status: "ready", targets } : { status: "error" });
      },
      () => {
        // Uma falha da consulta não pode derrubar a gaveta; nada do erro é mostrado ou logado.
        if (current) setLoaded({ status: "error" });
      },
    );
    return () => {
      current = false;
    };
  }, [paymentId]);

  const back = onCancel ? (
    <Button type="button" variant="outline" className="h-11" onClick={onCancel} disabled={pending}>
      Voltar
    </Button>
  ) : null;

  if (loaded.status === "loading") {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Carregando atendimentos…
      </p>
    );
  }
  if (loaded.status === "error") {
    return (
      <div className="flex flex-col gap-2">
        <p role="alert" className="text-sm text-destructive">
          Não foi possível carregar os atendimentos.
        </p>
        {back}
      </div>
    );
  }
  if (loaded.targets.length === 0) {
    return (
      <div className="flex flex-col gap-2">
        <p className="text-sm text-muted-foreground">
          Nenhum atendimento do mesmo paciente com o mesmo valor e sem pagamento.
        </p>
        {back}
      </div>
    );
  }

  return (
    <form action={formAction} className="flex flex-col gap-4" noValidate>
      <input type="hidden" name="paymentId" value={paymentId} />
      <FormErrorBox state={state} errorRef={errorRef} />
      <fieldset className="flex min-w-0 flex-col gap-2" disabled={pending}>
        <legend className="mb-1.5 text-sm font-medium">Atendimento que vai usar este pagamento</legend>
        {loaded.targets.map((target) => (
          <label
            key={target.appointmentId}
            className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border border-border px-3 py-1 text-sm has-[:checked]:border-foreground has-[:checked]:bg-muted/60 md:min-h-9"
          >
            <input type="radio" name="targetAppointmentId" value={target.appointmentId} className="size-4 shrink-0" />
            <span className="min-w-0 break-words">{optionText(target)}</span>
          </label>
        ))}
      </fieldset>
      <div className="flex flex-col gap-2">
        <Button type="submit" className="h-11" disabled={pending}>
          {pending ? "Usando…" : "Usar neste atendimento"}
        </Button>
        {back}
      </div>
    </form>
  );
}
