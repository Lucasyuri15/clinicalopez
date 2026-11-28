/**
 * Tipos e rótulos da cobrança dos atendimentos particulares (Fase 5A). PURO.
 * Dinheiro é sempre inteiro em centavos; datas de calendário são "AAAA-MM-DD" (Brasília).
 */
export const PAYMENT_METHODS = ["cash", "pix", "debit_card", "credit_card"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  cash: "Dinheiro",
  pix: "PIX",
  debit_card: "Cartão de débito",
  credit_card: "Cartão de crédito",
};

/** Quem paga o atendimento ao agendar: o padrão do paciente, particular ou um convênio. */
export const PAYER_CHOICES = ["default", "particular", "insurance"] as const;
export type PayerChoice = (typeof PAYER_CHOICES)[number];

/** Um pagamento, como a tela o recebe (só a equipe; o profissional nunca recebe nada disto). */
export type PaymentRecord = {
  id: string;
  appointmentId: string;
  amountCents: number;
  method: PaymentMethod;
  /** Data real do pagamento (`AAAA-MM-DD`). */
  paidOn: string;
  /** Quando foi desfeito (erro de lançamento); desfeito nunca conta. */
  undoneAt: Date | null;
  /** Data em que o dinheiro foi devolvido, se foi. */
  refundedOn: string | null;
  /** Id do pagamento de origem, quando este veio de "usar em outro atendimento". */
  transferredFrom: string | null;
};

/** O pagador copiado para o atendimento. `null` no atendimento todo (antigo) = sem cobrança. */
export type Payer = {
  insuranceId: string | null;
  insuranceName: string | null;
  /** Valor particular copiado do serviço, em centavos; `null` = serviço sem valor cadastrado. */
  priceCents: number | null;
};
