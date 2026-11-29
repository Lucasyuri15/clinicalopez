"use client";

import { useEffect, useState } from "react";

import { FormErrorBox, useFormAction } from "@/components/agenda/form-action";
import { Button } from "@/components/ui/button";
import { formatBRL } from "@/lib/money";
import { changePayerAction, payerOptionsAction } from "@/server/billing/actions";
import type { PayerOptions } from "@/server/billing/queries";

type Props = {
  appointmentId: string;
  /** Para quem trocar: de particular para o convênio do paciente, ou do convênio para particular. */
  to: "insurance" | "particular";
  patientId: string;
  serviceId: string;
  onDone: () => void;
  onCancel: () => void;
};

type Loaded = { status: "loading" } | { status: "error" } | { status: "ready"; options: PayerOptions };

/**
 * Trocar a forma de um atendimento ainda sem pagamento, nos dois sentidos. Para o convênio só mostra a troca se
 * o cadastro do paciente tem convênio ativo; para particular sempre mostra, e o servidor recusa (com a mensagem
 * fixa) se o catálogo não tem valor particular. O servidor recalcula o valor pelo catálogo e recusa o que não
 * pode (atendimento fechado ou já pago).
 */
export function PayerSwitch({ appointmentId, to, patientId, serviceId, onDone, onCancel }: Props) {
  const [loaded, setLoaded] = useState<Loaded>({ status: "loading" });
  const { state, formAction, pending, errorRef } = useFormAction(changePayerAction, onDone);

  useEffect(() => {
    // Para particular não há o que consultar: o servidor confere o valor ao gravar.
    if (to === "particular") return;
    let current = true;
    payerOptionsAction(patientId, serviceId).then(
      (options) => {
        if (current) setLoaded(options ? { status: "ready", options } : { status: "error" });
      },
      () => {
        if (current) setLoaded({ status: "error" });
      },
    );
    return () => {
      current = false;
    };
  }, [to, patientId, serviceId]);

  const back = (
    <Button type="button" variant="outline" className="h-11" onClick={onCancel} disabled={pending}>
      Voltar
    </Button>
  );

  if (to === "particular") {
    return (
      <form action={formAction} className="flex flex-col gap-4" noValidate>
        <input type="hidden" name="appointmentId" value={appointmentId} />
        <input type="hidden" name="payer" value="particular" />
        <FormErrorBox state={state} errorRef={errorRef} />
        <p className="text-sm">Trocar para Particular. O valor é recalculado pelo catálogo.</p>
        <div className="flex flex-col gap-2">
          <Button type="submit" className="h-11" disabled={pending}>
            {pending ? "Trocando…" : "Confirmar troca"}
          </Button>
          {back}
        </div>
      </form>
    );
  }

  if (loaded.status === "loading") {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Verificando o convênio do paciente…
      </p>
    );
  }
  if (loaded.status === "error") {
    return (
      <div className="flex flex-col gap-2">
        <p role="alert" className="text-sm text-destructive">
          Não foi possível verificar o convênio.
        </p>
        {back}
      </div>
    );
  }
  const { insurance } = loaded.options;
  if (!insurance) {
    return (
      <div className="flex flex-col gap-2">
        <p className="text-sm text-muted-foreground">O paciente não tem convênio ativo no cadastro.</p>
        {back}
      </div>
    );
  }

  return (
    <form action={formAction} className="flex flex-col gap-4" noValidate>
      <input type="hidden" name="appointmentId" value={appointmentId} />
      <input type="hidden" name="payer" value="insurance" />
      <FormErrorBox state={state} errorRef={errorRef} />
      <p className="text-sm">
        Trocar para Convênio {insurance.name} ·{" "}
        {insurance.priceCents === null ? "sem valor de tabela" : formatBRL(insurance.priceCents)}. O valor é recalculado
        pelo catálogo.
      </p>
      <div className="flex flex-col gap-2">
        <Button type="submit" className="h-11" disabled={pending}>
          {pending ? "Trocando…" : "Confirmar troca"}
        </Button>
        {back}
      </div>
    </form>
  );
}
