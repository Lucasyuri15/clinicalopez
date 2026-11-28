import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PayerOptions } from "@/server/billing/queries";

const mocks = vi.hoisted(() => ({ payerOptionsAction: vi.fn() }));
// A ação é "use server" (só roda no servidor): aqui entra uma dublê com o mesmo contrato.
vi.mock("@/server/billing/actions", () => ({ payerOptionsAction: mocks.payerOptionsAction }));

import { PayerField } from "./payer-field";

const PATIENT = "11111111-1111-4111-8111-111111111111";
const SERVICE = "22222222-2222-4222-8222-222222222222";
const OTHER_SERVICE = "33333333-3333-4333-8333-333333333333";

const particularOnly: PayerOptions = { default: "particular", particular: { priceCents: 15000 }, insurance: null };
const withInsurance: PayerOptions = {
  default: "insurance",
  particular: { priceCents: 15000 },
  insurance: { name: "Saúde Fictícia", priceCents: 9000 },
};

afterEach(cleanup);
beforeEach(() => vi.resetAllMocks());

/** O que o formulário enviaria no campo `payer` (null = o campo não é enviado). */
function sentPayer(container: HTMLElement) {
  const form = container.querySelector("form")!;
  return new FormData(form).get("payer");
}

function renderField(patientId: string | null, serviceId: string | null) {
  return render(
    <form>
      <PayerField patientId={patientId} serviceId={serviceId} />
    </form>,
  );
}

describe("PayerField", () => {
  it("sem paciente ou sem serviço não consulta nada nem envia o campo", () => {
    const { container, rerender } = renderField(null, SERVICE);
    expect(mocks.payerOptionsAction).not.toHaveBeenCalled();
    expect(sentPayer(container)).toBeNull();
    rerender(
      <form>
        <PayerField patientId={PATIENT} serviceId={null} />
      </form>,
    );
    expect(mocks.payerOptionsAction).not.toHaveBeenCalled();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
  });

  it("enquanto carrega mostra 'Calculando valor…'", async () => {
    mocks.payerOptionsAction.mockReturnValue(new Promise(() => {}));
    renderField(PATIENT, SERVICE);
    expect(await screen.findByText("Calculando valor…")).toBeInTheDocument();
    expect(mocks.payerOptionsAction).toHaveBeenCalledWith(PATIENT, SERVICE);
  });

  it("sem convênio mostra só o particular com o valor em BRL e envia 'particular'", async () => {
    mocks.payerOptionsAction.mockResolvedValue(particularOnly);
    const { container } = renderField(PATIENT, SERVICE);
    expect(await screen.findByText(/Particular\s.\sR\$\s150,00/)).toBeInTheDocument();
    expect(screen.getByText("Forma de atendimento")).toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    expect(sentPayer(container)).toBe("particular");
  });

  it("com convênio mostra as duas formas com o padrão marcado e envia a escolhida", async () => {
    mocks.payerOptionsAction.mockResolvedValue(withInsurance);
    const { container } = renderField(PATIENT, SERVICE);
    const insurance = await screen.findByRole("radio", { name: /Convênio Saúde Fictícia\s.\sR\$\s90,00/ });
    const particular = screen.getByRole("radio", { name: /Particular\s.\sR\$\s150,00/ });
    expect(screen.getByRole("group", { name: "Forma de atendimento" })).toBeInTheDocument();
    expect(insurance).toBeChecked();
    expect(particular).not.toBeChecked();
    expect(sentPayer(container)).toBe("insurance");

    fireEvent.click(particular);
    expect(particular).toBeChecked();
    expect(sentPayer(container)).toBe("particular");
  });

  it("o padrão pode ser o particular mesmo havendo convênio", async () => {
    mocks.payerOptionsAction.mockResolvedValue({ ...withInsurance, default: "particular" });
    renderField(PATIENT, SERVICE);
    expect(await screen.findByRole("radio", { name: /^Particular/ })).toBeChecked();
  });

  it("valor nulo vira 'sem valor cadastrado' (particular) e 'sem valor de tabela' (convênio)", async () => {
    mocks.payerOptionsAction.mockResolvedValue({
      default: "insurance",
      particular: { priceCents: null },
      insurance: { name: "Saúde Fictícia", priceCents: null },
    } satisfies PayerOptions);
    renderField(PATIENT, SERVICE);
    expect(await screen.findByRole("radio", { name: /Particular\s.\ssem valor cadastrado/ })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /Convênio Saúde Fictícia\s.\ssem valor de tabela/ })).toBeInTheDocument();
  });

  it("particular sem valor e sem convênio avisa que o administrador precisa cadastrar", async () => {
    mocks.payerOptionsAction.mockResolvedValue({
      default: "particular",
      particular: { priceCents: null },
      insurance: null,
    } satisfies PayerOptions);
    renderField(PATIENT, SERVICE);
    expect(await screen.findByText(/Particular\s.\ssem valor cadastrado/)).toBeInTheDocument();
    expect(
      screen.getByText("Este serviço não tem valor particular cadastrado. Peça ao administrador para cadastrar."),
    ).toBeInTheDocument();
  });

  it.each([
    ["a ação devolve null", () => mocks.payerOptionsAction.mockResolvedValue(null)],
    ["a ação falha", () => mocks.payerOptionsAction.mockRejectedValue(new Error("boom"))],
  ])("%s: mostra o erro e envia 'default'", async (_name, arrange) => {
    arrange();
    const { container } = renderField(PATIENT, SERVICE);
    expect(await screen.findByText("Não foi possível carregar o valor.")).toBeInTheDocument();
    expect(sentPayer(container)).toBe("default");
  });

  it("ignora a resposta de uma escolha antiga quando o serviço muda no meio", async () => {
    let resolveFirst!: (value: PayerOptions) => void;
    mocks.payerOptionsAction
      .mockReturnValueOnce(new Promise<PayerOptions>((resolve) => (resolveFirst = resolve)))
      .mockResolvedValueOnce({ default: "particular", particular: { priceCents: 7000 }, insurance: null });
    const { rerender } = renderField(PATIENT, SERVICE);
    rerender(
      <form>
        <PayerField patientId={PATIENT} serviceId={OTHER_SERVICE} />
      </form>,
    );
    expect(await screen.findByText(/R\$\s70,00/)).toBeInTheDocument();

    resolveFirst(withInsurance); // chega depois da resposta nova
    await waitFor(() => expect(mocks.payerOptionsAction).toHaveBeenCalledTimes(2));
    await Promise.resolve();
    expect(screen.getByText(/R\$\s70,00/)).toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
  });

  it("trocar o serviço volta a 'Calculando valor…' e refaz a escolha pelo novo padrão", async () => {
    mocks.payerOptionsAction.mockResolvedValueOnce(withInsurance);
    const { rerender } = renderField(PATIENT, SERVICE);
    fireEvent.click(await screen.findByRole("radio", { name: /^Particular/ }));

    mocks.payerOptionsAction.mockReturnValueOnce(new Promise(() => {}));
    rerender(
      <form>
        <PayerField patientId={PATIENT} serviceId={OTHER_SERVICE} />
      </form>,
    );
    expect(await screen.findByText("Calculando valor…")).toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
  });
});
