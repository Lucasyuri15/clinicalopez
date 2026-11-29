"use client";

import { FormErrorBox, useFormAction } from "@/components/agenda/form-action";
import { Button } from "@/components/ui/button";
import { undoPaymentAction } from "@/server/billing/actions";

/**
 * Desfazer um pagamento (só admin: a ação e o gatilho conferem o papel de novo). A confirmação diz o que
 * acontece com o registro. Serve à gaveta do atendimento e às linhas do Financeiro.
 */
export function UndoForm({ paymentId, onDone, onCancel }: { paymentId: string; onDone: () => void; onCancel: () => void }) {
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
