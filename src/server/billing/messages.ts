import type { BillingFailure } from "./mutations";

/**
 * Mensagens FIXAS em pt-BR para cada motivo de recusa da cobrança (nunca texto do banco nem o que foi
 * digitado). Num módulo comum porque um arquivo `"use server"` só pode exportar funções.
 */
export const BILLING_MESSAGES: Record<BillingFailure | "generic", string> = {
  generic: "Não foi possível concluir. Tente novamente.",
  "not-found": "Atendimento ou pagamento não encontrado. Atualize a página e tente de novo.",
  changed: "O atendimento mudou. Atualize a página.",
  "already-paid": "Este atendimento já tem pagamento registrado.",
  "not-allowed": "Você não tem permissão para essa mudança.",
  "invalid-target": "Escolha um atendimento do mesmo paciente, particular, ainda não pago e de mesmo valor.",
  "no-price": "Este serviço não tem valor particular cadastrado. Peça ao administrador para cadastrar.",
  replaced: "O atendimento de origem já tem outro pagamento ou mudou de forma ou valor. Resolva aquele atendimento primeiro.",
  "refund-before-payment": "A data da devolução não pode ser anterior à do pagamento.",
  denied: "Não foi possível salvar. Confira os dados e tente de novo.",
  busy: "O sistema estava ocupado. Tente de novo.",
};
