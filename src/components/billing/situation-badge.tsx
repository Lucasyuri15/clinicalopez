import type { ChargeSituation } from "@/lib/billing/situation";

/**
 * Cores de status já existentes (as mesmas pares da situação do atendimento; nenhuma cor nova). A
 * situação vale pelo TEXTO, sempre visível: a cor só reforça. Classes literais (o Tailwind só gera o que enxerga).
 */
const TONES = {
  open: "bg-status-scheduled text-status-scheduled-foreground",
  paid: "bg-status-confirmed text-status-confirmed-foreground",
  attention: "bg-status-absent text-status-absent-foreground",
  neutral: "bg-status-cancelled text-status-cancelled-foreground",
} as const;

function toneOf(situation: ChargeSituation): keyof typeof TONES {
  switch (situation.kind) {
    case "pending":
      return situation.due ? "attention" : "open";
    case "paid":
      return "paid";
    case "to-refund":
      return "attention";
    default:
      return "neutral";
  }
}

export function SituationBadge({ situation, text }: { situation: ChargeSituation; text: string }) {
  return <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${TONES[toneOf(situation)]}`}>{text}</span>;
}
