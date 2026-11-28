"use client";

import { useId } from "react";

import { FormErrorBox, useFormAction } from "@/components/agenda/form-action";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { refundPaymentAction } from "@/server/billing/actions";

type Props = {
  paymentId: string;
  /** Dia do pagamento ("AAAA-MM-DD"): a devolução não pode ser anterior (o banco recusa e o pagamento encerrado não se corrige). */
  paidOn: string;
  /** Hoje em Brasília ("AAAA-MM-DD"): a data padrão e o limite do campo. */
  today: string;
  onDone: () => void;
  /** Sem isto o botão "Voltar" não aparece (uso numa lista, sem painel para fechar). */
  onCancel?: () => void;
};

/** Marcar como devolvido o dinheiro de um pagamento "a devolver". Independe da gaveta do atendimento. */
export function RefundForm({ paymentId, paidOn, today, onDone, onCancel }: Props) {
  const { state, formAction, pending, errorRef } = useFormAction(refundPaymentAction, onDone);
  const values = state?.values;
  const id = useId();

  return (
    <form action={formAction} className="flex flex-col gap-4" noValidate>
      <input type="hidden" name="paymentId" value={paymentId} />
      <FormErrorBox state={state} errorRef={errorRef} />
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-refunded-on`} className="text-sm font-medium">
          Data da devolução
        </label>
        <Input
          key={`refunded-on-${values?.refundedOn ?? "inicial"}`}
          id={`${id}-refunded-on`}
          name="refundedOn"
          type="date"
          min={paidOn}
          max={today}
          defaultValue={values?.refundedOn ?? today}
          disabled={pending}
        />
      </div>
      <div className="flex flex-col gap-2">
        <Button type="submit" className="h-11" disabled={pending}>
          {pending ? "Registrando…" : "Confirmar devolução"}
        </Button>
        {onCancel ? (
          <Button type="button" variant="outline" className="h-11" onClick={onCancel} disabled={pending}>
            Voltar
          </Button>
        ) : null}
      </div>
    </form>
  );
}
