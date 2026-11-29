import { expect, type Page } from "@playwright/test";

import { brtDate, brtInstant, esc, nextMonday } from "./support/agenda";
import { readUsers, testAs } from "./support/auth";
import {
  appointmentsState,
  catalogTag,
  deleteCatalog,
  deletePatients,
  deleteProfessionals,
  paymentsState,
  professionalIdByName,
  profileIdByEmail,
  removeParticularPrice,
  seedAppointment,
  seedPatients,
  seedPayment,
  seedProfessionals,
  seedSchedule,
} from "./support/db";
import { HAS_SUPABASE } from "./support/env";
import { acquireLoginLock } from "./support/login-lock";

/** Valor particular dos atendimentos montados aqui: R$ 80,00 (o `\s` cobre o espaço sem quebra do BRL). */
const PRICE_CENTS = 8000;
const PRICE_TEXT = /R\$\s80,00/;

const brDate = (iso: string) => iso.split("-").reverse().join("/");
const appointment = (page: Page, text: string | RegExp) => page.getByRole("button", { name: text });
const row = (page: Page, name: string) => page.getByRole("listitem").filter({ hasText: name });

/**
 * Cobrança dos particulares (Fase 5A). Cada teste cria os próprios dados etiquetados e o banco confirma o
 * que foi gravado. Atendimentos e pagamentos de cenário são montados pelo dono do banco; as ações que o
 * teste prova passam pela tela. O que o profissional NÃO vê está no bloco serial do fim (o login dele só
 * liga a um profissional por vez). Só dados FICTÍCIOS.
 */
function describeBilling(role: "admin" | "reception") {
  const test = testAs(role);
  test.describe(`perfil ${role}: cobrança`, () => {
    test.skip(!HAS_SUPABASE, "Sem .env.local do Supabase dev: e2e de autenticação pulados.");

    let tag = "";
    let seeded: Awaited<ReturnType<typeof seedProfessionals>>;
    let patients: Awaited<ReturnType<typeof seedPatients>>;
    let monday = "";
    let createdBy = "";
    let ownId = "";
    const today = brtDate(new Date());
    test.beforeEach(async ({}, testInfo) => {
      tag = catalogTag();
      seeded = await seedProfessionals(tag);
      await seedSchedule(seeded);
      patients = await seedPatients(tag, seeded);
      monday = nextMonday();
      createdBy = await profileIdByEmail(readUsers()[`${testInfo.project.name}-${role}`]?.email ?? "");
      ownId = await professionalIdByName(seeded.own.name);
    });
    test.afterEach(async () => {
      if (!tag) return;
      // Ordem: pacientes (com atendimentos e pagamentos), profissionais, catálogo.
      await deletePatients(tag);
      await deleteProfessionals(tag);
      await deleteCatalog(tag);
      tag = "";
    });

    const dayUrl = () => `/agenda?view=day&date=${monday}&professional=${ownId}`;
    const financeUrl = (tab: string) => `/financeiro?aba=${tab}&profissional=${ownId}`;
    const seedPrivate = (startsAt: Date, patientName: string, status?: "cancelled") =>
      seedAppointment({
        professionalName: seeded.own.name,
        patientName,
        serviceName: seeded.physioService,
        startsAt,
        durationMinutes: 50,
        createdBy,
        priceCents: PRICE_CENTS,
        status,
      });

    /** Cenário de transferência: origem cancelada e paga (A), destino aberto do mesmo valor (B), mesmo paciente. */
    async function seedTransferScenario() {
      const name = patients.loose.name;
      const origin = await seedPrivate(brtInstant(monday, "09:00"), name, "cancelled");
      await seedPayment({ appointmentId: origin, method: "cash", paidOn: today, createdBy });
      await seedPrivate(brtInstant(monday, "10:00"), name);
      return name;
    }

    /** Em Financeiro > A devolver, leva o dinheiro da origem para o atendimento aberto. */
    async function transferFromFinance(page: Page, name: string) {
      await page.goto(financeUrl("devolver"));
      const line = row(page, name);
      await expect(line).toHaveCount(1);
      await line.getByRole("button", { name: "Usar em outro atendimento" }).click();
      await line.getByRole("radio").check();
      await line.getByRole("button", { name: "Usar neste atendimento" }).click();
      await expect(row(page, name)).toHaveCount(0);
    }

    if (role === "reception") {
      test("registra pagamento em dinheiro, cancela e devolve: lista, recebidos e banco seguem", async ({ page, isMobile }) => {
        test.skip(isMobile, "fluxo longo: só no desktop");
        test.setTimeout(120_000);
        const name = patients.loose.name;
        await seedPrivate(brtInstant(monday, "09:00"), name);

        await page.goto(dayUrl());
        await appointment(page, new RegExp(`09:00–09:50, ${esc(name)}`)).click();
        const sheet = page.getByRole("dialog");
        const charge = sheet.getByRole("region", { name: "Cobrança" });
        await expect(charge).toContainText("Particular");
        await expect(charge).toContainText(PRICE_TEXT);
        await expect(charge).toContainText("Pendente");

        await charge.getByRole("button", { name: "Registrar pagamento" }).click();
        await charge.getByLabel("Dinheiro").check();
        await charge.getByRole("button", { name: "Confirmar pagamento" }).click();
        await expect(charge).toContainText(`Pago em ${brDate(today)} · Dinheiro`);
        // a recepção não desfaz pagamento
        await expect(charge.getByRole("button", { name: "Desfazer pagamento" })).toHaveCount(0);
        expect(await paymentsState(tag)).toMatchObject([
          { patient: name, amountCents: PRICE_CENTS, method: "cash", paidOn: today, undone: false, refundedOn: null, transferred: false },
        ]);

        // cancelar o atendimento pago deixa o dinheiro "a devolver"
        await sheet.getByRole("button", { name: "Cancelar atendimento" }).click();
        await sheet.getByLabel("Motivo do cancelamento").fill("Paciente desmarcou por telefone");
        await sheet.getByRole("button", { name: "Confirmar cancelamento" }).click();
        await expect(page.getByRole("dialog")).toHaveCount(0);
        expect((await appointmentsState(tag))[0]?.status).toBe("cancelled");

        await page.goto(financeUrl("devolver"));
        const line = row(page, name);
        await expect(line).toHaveCount(1);
        await expect(line).toContainText("Atendimento cancelado");
        await expect(line).toContainText(`Pago em ${brDate(today)} · Dinheiro`);
        await expect(line).toContainText(PRICE_TEXT);
        await line.getByRole("button", { name: "Marcar como devolvido" }).click();
        await line.getByRole("button", { name: "Confirmar devolução" }).click();
        await expect(row(page, name)).toHaveCount(0);
        await expect(page.getByText("Nada a devolver.")).toBeVisible();

        // devolvido: sai de "A devolver" e aparece em "Recebidos" com a devolução
        await page.goto(financeUrl("recebidos"));
        const received = row(page, name);
        await expect(received).toHaveCount(1);
        await expect(received).toContainText(`Devolvido em ${brDate(today)}`);
        await expect(page.getByText(/Devolvido R\$\s80,00/)).toBeVisible();
        expect(await paymentsState(tag)).toMatchObject([{ method: "cash", undone: false, refundedOn: today }]);
      });

      test("recusa agendar como particular num serviço sem valor particular, sem gravar nada", async ({ page, isMobile }) => {
        test.skip(isMobile, "fluxo longo: só no desktop");
        test.setTimeout(90_000);
        await removeParticularPrice(seeded.physioService);

        await page.goto(dayUrl());
        await page.getByRole("button", { name: "Agendar", exact: true }).click();
        const sheet = page.getByRole("dialog");
        await sheet.getByLabel("Paciente", { exact: true }).fill(patients.loose.name);
        await sheet.getByRole("button", { name: new RegExp(esc(patients.loose.name)) }).click();
        await sheet.getByLabel("Serviço", { exact: true }).selectOption({ label: `${seeded.physioService} (50 min)` });
        await expect(sheet.getByText("Particular · sem valor cadastrado")).toBeVisible();
        await sheet.getByLabel("Horário de início").fill("09:00");
        await sheet.getByRole("button", { name: "Agendar", exact: true }).click();
        await expect(sheet.getByTestId("form-error")).toContainText(
          "Este serviço não tem valor particular cadastrado. Peça ao administrador para cadastrar.",
        );
        expect(await appointmentsState(tag)).toEqual([]);
      });
    }

    test(
      role === "reception"
        ? "transfere o pagamento para outro atendimento do mesmo valor; a recepção não desfaz"
        : "o admin desfaz o pagamento do destino e a origem volta a \"A devolver\"",
      async ({ page, isMobile }) => {
        test.skip(isMobile, "fluxo longo: só no desktop");
        test.setTimeout(120_000);
        const name = await seedTransferScenario();

        await page.goto(financeUrl("devolver"));
        await expect(row(page, name)).toContainText("Pago em");
        await transferFromFinance(page, name);

        const payments = await paymentsState(tag);
        expect(payments).toMatchObject([
          { transferred: false, undone: false, refundedOn: null },
          { transferred: true, undone: false, amountCents: PRICE_CENTS },
        ]);

        // o destino está pago; a origem diz que o valor foi usado em outro atendimento
        await page.goto(dayUrl());
        await appointment(page, new RegExp(`10:00–10:50, ${esc(name)}`)).click();
        const sheet = page.getByRole("dialog");
        const charge = sheet.getByRole("region", { name: "Cobrança" });
        await expect(charge).toContainText(`Pago em ${brDate(today)} · Dinheiro`);
        await expect(charge).toContainText("Valor vindo de outro atendimento");

        if (role === "reception") {
          await expect(charge.getByRole("button", { name: "Desfazer pagamento" })).toHaveCount(0);
          await sheet.getByRole("button", { name: "Fechar" }).click();
          await appointment(page, new RegExp(`09:00–09:50, ${esc(name)}.*Cancelada`)).click();
          await expect(page.getByRole("dialog").getByRole("region", { name: "Cobrança" })).toContainText("Usado em outro atendimento");
          return;
        }

        // admin: desfaz o pagamento do destino
        await charge.getByRole("button", { name: "Desfazer pagamento" }).click();
        await charge.getByRole("button", { name: "Confirmar" }).click();
        await expect(charge).toContainText("Pendente");
        expect((await paymentsState(tag)).map((p) => [p.transferred, p.undone])).toEqual([
          [false, false],
          [true, true],
        ]);

        // a origem volta à lista "A devolver"
        await page.goto(financeUrl("devolver"));
        await expect(row(page, name)).toHaveCount(1);
        await expect(row(page, name)).toContainText("Atendimento cancelado");
      },
    );
  });
}

describeBilling("reception");
describeBilling("admin");

/**
 * O profissional nunca vê forma, valor, pagamento nem sabe que há cobrança (nem no HTML), e não abre o
 * Financeiro. SERIAL: o login dele só liga a um profissional por vez.
 */
const asProfessional = testAs("professional");
asProfessional.describe("cobrança: o profissional", () => {
  asProfessional.describe.configure({ mode: "serial" });
  asProfessional.skip(!HAS_SUPABASE, "Sem .env.local do Supabase dev: e2e de autenticação pulados.");

  let releaseLogin: (() => void) | undefined;
  asProfessional.beforeAll(async ({}, testInfo) => {
    testInfo.setTimeout(10 * 60_000);
    releaseLogin = await acquireLoginLock(`${testInfo.project.name}-professional`);
  });
  asProfessional.afterAll(() => {
    releaseLogin?.();
  });

  let tag = "";
  asProfessional.afterEach(async () => {
    if (!tag) return;
    await deletePatients(tag);
    await deleteProfessionals(tag); // solta o login ANTES do teardown apagar o usuário
    await deleteCatalog(tag);
    tag = "";
  });

  asProfessional("a gaveta do atendimento não traz forma, valor nem pagamento; o Financeiro redireciona", async ({ page, isMobile }, testInfo) => {
    asProfessional.skip(isMobile, "fluxo longo: só no desktop");
    tag = catalogTag();
    const loginProfileId = await profileIdByEmail(readUsers()[`${testInfo.project.name}-professional`]?.email ?? "");
    const adminId = await profileIdByEmail(readUsers()[`${testInfo.project.name}-admin`]?.email ?? "");
    const seeded = await seedProfessionals(tag, { linkProfileId: loginProfileId });
    const patients = await seedPatients(tag, seeded);
    const monday = nextMonday();
    const id = await seedAppointment({
      professionalName: seeded.own.name,
      patientName: patients.own.name,
      serviceName: seeded.physioService,
      startsAt: brtInstant(monday, "10:00"),
      durationMinutes: 50,
      createdBy: adminId,
      priceCents: 4321,
    });
    await seedPayment({ appointmentId: id, method: "pix", paidOn: brtDate(new Date()), createdBy: adminId });

    await page.goto(`/agenda?view=day&date=${monday}`);
    await appointment(page, new RegExp(`10:00–10:50, ${esc(patients.own.name)}`)).click();
    const sheet = page.getByRole("dialog");
    await expect(sheet).toContainText(patients.own.name);
    for (const text of ["Forma", "Valor", "Pago", "Pendente"]) {
      await expect(sheet.getByText(text, { exact: true })).toHaveCount(0);
    }
    await expect(sheet.getByRole("region", { name: "Cobrança" })).toHaveCount(0);
    await expect(sheet).not.toContainText("R$");
    const html = await page.content();
    for (const secret of ["43,21", "Cobrança", "PIX"]) {
      expect(html, secret).not.toContain(secret);
    }

    await page.goto("/financeiro");
    await expect(page).toHaveURL(/\/dashboard\?acesso=negado/);
  });
});
