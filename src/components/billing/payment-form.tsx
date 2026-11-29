"use client";

import { useId } from "react";

import { FormErrorBox, useFormAction } from "@/components/agenda/form-action";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PAYMENT_METHODS, PAYMENT_METHOD_LABELS } from "@/lib/billing/methods";
import { registerPaymentAction } from "@/server/billing/actions";

type Props = {
  appointmentId: string;
  /** Hoje em Brasília ("AAAA-MM-DD"): a data padrão e o limite do campo. */
  today: string;
  onDone: () => void;
  onCancel: () => void;
};

/** Registrar o pagamento de um atendimento particular: forma (obrigatória, sem padrão) e data. Quem registrou e o valor vêm do servidor. */
export function PaymentForm({ appointmentId, today, onDone, onCancel }: Props) {
  const { state, formAction, pending, errorRef } = useFormAction(registerPaymentAction, onDone);
  const values = state?.values;
  const id = useId();

  return (
    <form action={formAction} className="flex flex-col gap-4" noValidate>
      <input type="hidden" name="appointmentId" value={appointmentId} />
      <FormErrorBox state={state} errorRef={errorRef} />
      {/* A chave é o valor que o SERVIDOR devolveu: o React limpa o formulário depois de cada ação. */}
      <fieldset key={`method-${values?.method ?? "inicial"}`} className="flex min-w-0 flex-col gap-2" disabled={pending}>
        <legend className="mb-1.5 text-sm font-medium">Forma de pagamento</legend>
        {PAYMENT_METHODS.map((method) => (
          <label
            key={method}
            className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border border-border px-3 text-sm has-[:checked]:border-foreground has-[:checked]:bg-muted/60 md:min-h-9"
          >
            <input type="radio" name="method" value={method} defaultChecked={values?.method === method} className="size-4 shrink-0" />
            {PAYMENT_METHOD_LABELS[method]}
          </label>
        ))}
      </fieldset>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-paid-on`} className="text-sm font-medium">
          Data do pagamento
        </label>
        <Input
          key={`paid-on-${values?.paidOn ?? "inicial"}`}
          id={`${id}-paid-on`}
          name="paidOn"
          type="date"
          max={today}
          defaultValue={values?.paidOn ?? today}
          disabled={pending}
        />
      </div>
      <div className="flex flex-col gap-2">
        <Button type="submit" className="h-11" disabled={pending}>
          {pending ? "Registrando…" : "Confirmar pagamento"}
        </Button>
        <Button type="button" variant="outline" className="h-11" onClick={onCancel} disabled={pending}>
          Voltar
        </Button>
      </div>
    </form>
  );
}
