"use client";

import { useEffect, useState } from "react";

import { formatBRL } from "@/lib/money";
import { payerOptionsAction } from "@/server/billing/actions";
import type { PayerOptions } from "@/server/billing/queries";

type Choice = "particular" | "insurance";

/** Resposta de uma consulta, amarrada à escolha (paciente + serviço) que a pediu; `null` = falhou. */
type Loaded = { key: string; options: PayerOptions | null };

const NO_PRICE_MESSAGE = "Este serviço não tem valor particular cadastrado. Peça ao administrador para cadastrar.";

const priceText = (priceCents: number | null, missing: string) =>
  priceCents === null ? missing : formatBRL(priceCents);

/**
 * Forma de atendimento ao agendar (só a equipe vê esta tela). Com paciente e serviço escolhidos, pede ao
 * servidor as formas e o valor de cada uma e envia a escolhida em `name="payer"`. Sem convênio no cadastro
 * do paciente, só mostra o valor particular. Se não conseguir carregar, envia `default`: o servidor
 * decide pela mesma regra e recusa o que não tem valor. Quem decide o valor é sempre o servidor; o que
 * aparece aqui é só informação.
 */
export function PayerField({ patientId, serviceId }: { patientId: string | null; serviceId: string | null }) {
  const key = patientId && serviceId ? `${patientId}:${serviceId}` : null;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [picked, setPicked] = useState<{ key: string; choice: Choice } | null>(null);

  useEffect(() => {
    if (!patientId || !serviceId || !key) return;
    // Trocar paciente ou serviço antes da resposta chegar descarta a resposta antiga.
    let current = true;
    payerOptionsAction(patientId, serviceId).then(
      (options) => {
        if (current) setLoaded({ key, options });
      },
      () => {
        // Uma falha da consulta não pode derrubar a agenda; nada do erro é mostrado ou logado.
        if (current) setLoaded({ key, options: null });
      },
    );
    return () => {
      current = false;
    };
  }, [patientId, serviceId, key]);

  if (!key) {
    return (
      <p className="text-xs text-muted-foreground">Escolha o paciente e o serviço para ver o valor.</p>
    );
  }

  // A resposta guardada é de outra escolha: ainda não chegou a desta.
  if (!loaded || loaded.key !== key) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Calculando valor…
      </p>
    );
  }

  if (!loaded.options) {
    return (
      <div className="flex flex-col gap-1.5">
        <input type="hidden" name="payer" value="default" />
        <p role="alert" className="text-sm text-destructive">
          Não foi possível carregar o valor.
        </p>
      </div>
    );
  }

  const { options } = loaded;
  const particularText = `Particular · ${priceText(options.particular.priceCents, "sem valor cadastrado")}`;

  if (!options.insurance) {
    return (
      <fieldset className="flex min-w-0 flex-col gap-1.5">
        <legend className="mb-1.5 text-sm font-medium">Forma de atendimento</legend>
        <input type="hidden" name="payer" value="particular" />
        <p className="text-sm">{particularText}</p>
        {options.particular.priceCents === null ? (
          <p className="text-xs text-destructive">{NO_PRICE_MESSAGE}</p>
        ) : null}
      </fieldset>
    );
  }

  const choice = picked?.key === key ? picked.choice : options.default;
  const rows: { value: Choice; text: string }[] = [
    { value: "particular", text: particularText },
    {
      value: "insurance",
      text: `Convênio ${options.insurance.name} · ${priceText(options.insurance.priceCents, "sem valor de tabela")}`,
    },
  ];

  return (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className="mb-1.5 text-sm font-medium">Forma de atendimento</legend>
      {rows.map((row) => (
        <label
          key={row.value}
          className="flex min-h-11 items-center gap-3 rounded-lg border border-border px-3 text-sm has-[:checked]:border-foreground has-[:checked]:bg-muted/60 md:min-h-9"
        >
          <input
            type="radio"
            name="payer"
            value={row.value}
            checked={choice === row.value}
            onChange={() => setPicked({ key, choice: row.value })}
            className="size-4 shrink-0"
          />
          <span className="min-w-0 break-words">{row.text}</span>
        </label>
      ))}
    </fieldset>
  );
}
