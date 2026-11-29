import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { authUsers } from "drizzle-orm/supabase";

/**
 * Sem `server-only` de propósito: o drizzle-kit carrega este arquivo fora do Next.
 * As políticas de RLS e os grants ficam em migrações SQL (ver migrations/).
 */

export const userRole = pgEnum("user_role", [
  "admin",
  "reception",
  "professional",
]);

export type UserRole = (typeof userRole.enumValues)[number];

/** Perfil de cada usuário do Supabase Auth: define o papel (RBAC). */
export const profiles = pgTable("profiles", {
  // Mesmo ID do usuário em auth.users. `restrict`: não permite apagar o usuário
  // do Auth deixando o perfil órfão (exclusão é sempre lógica, via deleted_at).
  id: uuid("id")
    .primaryKey()
    .references(() => authUsers.id, { onDelete: "restrict" }),
  fullName: text("full_name").notNull(),
  role: userRole("role").notNull(),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
}, (table) => [
  // Só para a FK composta de `professionals` (perfil vinculado precisa ter o papel `professional`).
  unique("profiles_id_role_uq").on(table.id, table.role),
]).enableRLS();

/**
 * Tentativas de login/2FA para o limite próprio (ver `src/lib/auth/rate-limit-policy.ts`).
 * Cada tentativa grava uma linha ANTES de chamar o Supabase (fecha a corrida de tentativas
 * em paralelo); sucesso ou bloqueio apagam a linha, então o que sobra são as falhas.
 *
 * Só as funções `app.rate_limit_*` (SECURITY DEFINER, executáveis só por `app_backend`) a
 * tocam: RLS ligada, SEM política e SEM grant para anon/authenticated (nem pela Data API).
 * Não segue o modelo "RLS por perfil" de propósito: não há perfil, ninguém lê ou escreve
 * esta tabela diretamente. Grants e funções: migração 0005.
 */
export const authAttempts = pgTable(
  "auth_attempts",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    /** `login` (senha) ou `mfa` (código do 2FA). */
    kind: text("kind").notNull(),
    /** IPv4 ou prefixo /64 do IPv6 (ver `clientIpFrom`), ou `unknown`. */
    ip: text("ip").notNull(),
    /** SHA-256 (hex) do e-mail normalizado (login) ou do ID do usuário (2FA): sem PII em claro. */
    subjectHash: text("subject_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check("auth_attempts_kind_check", sql`${table.kind} in ('login', 'mfa')`),
    check("auth_attempts_ip_check", sql`char_length(${table.ip}) between 1 and 64`),
    check("auth_attempts_subject_check", sql`${table.subjectHash} ~ '^[0-9a-f]{64}$'`),
    index("auth_attempts_ip_idx").on(table.kind, table.ip, table.createdAt),
    index("auth_attempts_pair_idx").on(table.kind, table.subjectHash, table.ip, table.createdAt),
    index("auth_attempts_created_idx").on(table.createdAt),
  ],
).enableRLS();

/**
 * Especialidades. Mesma lista de `SPECIALTIES` em `src/lib/catalog/labels.ts` (duplicada de
 * propósito para o código de tela não importar o Drizzle; um teste confere que são iguais).
 */
export const specialty = pgEnum("specialty", [
  "physiotherapy",
  "dentistry",
  "psychology",
]);

/**
 * Catálogo (1B-1): serviços, convênios e valores. RLS e grants em migração SQL (0007).
 * Quem lê: `services` admin/recepção/profissional; `insurances` e `service_prices` só
 * admin/recepção (o profissional NUNCA vê valores: por isso o valor não é coluna de
 * `services`, a RLS é por linha). Quem escreve: só admin. Sem DELETE (exclusão lógica).
 */
export const services = pgTable(
  "services",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    specialty: specialty("specialty").notNull(),
    durationMinutes: smallint("duration_minutes").notNull(),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    check("services_name_check", sql`char_length(${table.name}) between 1 and 120 and ${table.name} ~ '^\\S(.*\\S)?$'`),
    check("services_duration_check", sql`${table.durationMinutes} between 5 and 480`),
    // Só para a FK composta de `professional_services` (serviço e profissional da mesma especialidade).
    unique("services_id_specialty_uq").on(table.id, table.specialty),
    uniqueIndex("services_specialty_name_uq")
      .on(table.specialty, sql`lower(${table.name})`)
      .where(sql`${table.deletedAt} is null`),
  ],
).enableRLS();

export const insurances = pgTable(
  "insurances",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    check("insurances_name_check", sql`char_length(${table.name}) between 1 and 120 and ${table.name} ~ '^\\S(.*\\S)?$'`),
    uniqueIndex("insurances_name_uq")
      .on(sql`lower(${table.name})`)
      .where(sql`${table.deletedAt} is null`),
  ],
).enableRLS();

/**
 * Valor de um serviço: `insurance_id` nulo = valor PARTICULAR; preenchido = valor do convênio.
 * Ao agendar/cobrar (fases 2 e 5) o valor deve ser COPIADO para o atendimento: o preço de
 * hoje não pode reescrever o histórico.
 */
export const servicePrices = pgTable(
  "service_prices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    serviceId: uuid("service_id")
      .notNull()
      .references(() => services.id, { onDelete: "restrict" }),
    insuranceId: uuid("insurance_id").references(() => insurances.id, {
      onDelete: "restrict",
    }),
    priceCents: integer("price_cents").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    check("service_prices_price_check", sql`${table.priceCents} between 0 and 10000000`),
    uniqueIndex("service_prices_particular_uq")
      .on(table.serviceId)
      .where(sql`${table.insuranceId} is null and ${table.deletedAt} is null`),
    uniqueIndex("service_prices_insurance_uq")
      .on(table.serviceId, table.insuranceId)
      .where(sql`${table.insuranceId} is not null and ${table.deletedAt} is null`),
    index("service_prices_insurance_idx").on(table.insuranceId),
  ],
).enableRLS();

/**
 * Profissionais de saúde (1B-2a). Quem lê: admin (todos), recepção (não removidos) e o próprio
 * profissional (só a linha cujo `profile_id` é o dele). Quem escreve: só admin. Sem DELETE
 * (exclusão lógica). RLS e grants em migração SQL.
 *
 * O vínculo com o login (`profile_id`) é opcional e único. O banco garante que o perfil
 * vinculado tem papel `professional` pela FK composta `(profile_id, link_role)` ->
 * `profiles(id, role)`, com `link_role` fixo em `professional` (sem trigger). O conselho
 * (CREFITO/CRO/CRP) é derivado da especialidade: não é guardado.
 */
export const professionals = pgTable(
  "professionals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    fullName: text("full_name").notNull(),
    specialty: specialty("specialty").notNull(),
    /** Número do registro no conselho (texto livre; opcional). */
    registration: text("registration"),
    /** Só dígitos: DDD + número (10 ou 11). */
    phone: text("phone"),
    email: text("email"),
    profileId: uuid("profile_id"),
    linkRole: userRole("link_role").notNull().default("professional"),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    check(
      "professionals_name_check",
      sql`char_length(${table.fullName}) between 1 and 120 and ${table.fullName} ~ '^\\S(.*\\S)?$'`,
    ),
    check(
      "professionals_registration_check",
      sql`${table.registration} is null or (char_length(${table.registration}) between 3 and 30 and ${table.registration} ~ '^\\S(.*\\S)?$')`,
    ),
    check("professionals_phone_check", sql`${table.phone} is null or ${table.phone} ~ '^[0-9]{10,11}$'`),
    check(
      "professionals_email_check",
      sql`${table.email} is null or (char_length(${table.email}) <= 254 and ${table.email} ~ '^[^\\s@]+@[^\\s@]+$')`,
    ),
    check("professionals_link_role_check", sql`${table.linkRole} = 'professional'`),
    // Um profissional REMOVIDO não guarda o login: sem isso o perfil ficaria preso (a FK composta
    // impediria mudar o papel dele) por um cadastro que ninguém mais vê. Remover = soltar o login.
    check(
      "professionals_removed_unlinked_check",
      sql`${table.deletedAt} is null or ${table.profileId} is null`,
    ),
    foreignKey({
      name: "professionals_profile_fk",
      columns: [table.profileId, table.linkRole],
      foreignColumns: [profiles.id, profiles.role],
    }).onDelete("restrict"),
    // Só para a FK composta de `professional_services`.
    unique("professionals_id_specialty_uq").on(table.id, table.specialty),
    uniqueIndex("professionals_profile_uq")
      .on(table.profileId)
      .where(sql`${table.profileId} is not null and ${table.deletedAt} is null`),
    uniqueIndex("professionals_specialty_name_uq")
      .on(table.specialty, sql`lower(${table.fullName})`)
      .where(sql`${table.deletedAt} is null`),
  ],
).enableRLS();

/**
 * Serviços que cada profissional realiza. `specialty` repetida de propósito: as duas FKs
 * compostas obrigam o profissional e o serviço a serem da MESMA especialidade (um
 * fisioterapeuta não recebe serviço de odontologia, nem por chamada direta ao banco).
 * Tabela de ligação (configuração, não registro clínico): o admin pode apagar linhas.
 */
export const professionalServices = pgTable(
  "professional_services",
  {
    professionalId: uuid("professional_id").notNull(),
    serviceId: uuid("service_id").notNull(),
    specialty: specialty("specialty").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ name: "professional_services_pk", columns: [table.professionalId, table.serviceId] }),
    foreignKey({
      name: "professional_services_professional_fk",
      columns: [table.professionalId, table.specialty],
      foreignColumns: [professionals.id, professionals.specialty],
    }).onDelete("restrict"),
    foreignKey({
      name: "professional_services_service_fk",
      columns: [table.serviceId, table.specialty],
      foreignColumns: [services.id, services.specialty],
    }).onDelete("restrict"),
    index("professional_services_service_idx").on(table.serviceId),
  ],
).enableRLS();

/**
 * Grade semanal de atendimento (1B-2b): uma linha por FAIXA (`weekday` 0 = domingo a 6;
 * `start_minute`/`end_minute` em minutos desde a meia-noite, de 5 em 5, faixa meio-aberta
 * `[início, fim)`). O intervalo de almoço é o vão entre duas faixas do mesmo dia. A exclusão
 * `professional_work_hours_no_overlap` (btree_gist, na migração SQL: o drizzle-kit não modela
 * exclusão) impede faixas sobrepostas do mesmo profissional no mesmo dia; faixas que só
 * encostam valem. Editar a semana = apagar e recriar as faixas numa transação (só o admin).
 */
export const professionalWorkHours = pgTable(
  "professional_work_hours",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    professionalId: uuid("professional_id")
      .notNull()
      .references(() => professionals.id, { onDelete: "restrict" }),
    weekday: smallint("weekday").notNull(),
    startMinute: smallint("start_minute").notNull(),
    endMinute: smallint("end_minute").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("professional_work_hours_weekday_check", sql`${table.weekday} between 0 and 6`),
    check(
      "professional_work_hours_range_check",
      sql`${table.startMinute} between 0 and 1435 and ${table.endMinute} between 5 and 1440 and ${table.startMinute} < ${table.endMinute} and ${table.startMinute} % 5 = 0 and ${table.endMinute} % 5 = 0`,
    ),
    index("professional_work_hours_professional_idx").on(table.professionalId, table.weekday, table.startMinute),
  ],
).enableRLS();

/**
 * Folgas e bloqueios (1B-2b): períodos em que o profissional NÃO atende, em UTC (as telas
 * convertem de/para o horário de Brasília). Folga de dia inteiro = da meia-noite do primeiro dia
 * à meia-noite depois do último; bloqueio parcial = horário dentro do período. Sobreposição
 * entre folgas é permitida (vale a união). `reason` é texto livre visível à recepção e ao
 * próprio profissional: a tela pede para NÃO registrar dado de saúde.
 */
export const professionalTimeOff = pgTable(
  "professional_time_off",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    professionalId: uuid("professional_id")
      .notNull()
      .references(() => professionals.id, { onDelete: "restrict" }),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    reason: text("reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("professional_time_off_period_check", sql`${table.startsAt} < ${table.endsAt}`),
    check(
      "professional_time_off_max_period_check",
      sql`${table.endsAt} - ${table.startsAt} <= interval '366 days'`,
    ),
    // Mesma faixa da validação do app (2000 a 2100): pega ano de dígitos trocados mesmo por fora do app.
    check(
      "professional_time_off_bounds_check",
      sql`${table.startsAt} >= timestamptz '2000-01-01 00:00:00+00' and ${table.endsAt} < timestamptz '2101-01-02 00:00:00+00'`,
    ),
    check(
      "professional_time_off_reason_check",
      sql`${table.reason} is null or (char_length(${table.reason}) between 1 and 120 and ${table.reason} ~ '^\\S(.*\\S)?$')`,
    ),
    index("professional_time_off_professional_idx").on(table.professionalId, table.startsAt),
  ],
).enableRLS();

/**
 * Pacientes (1B-3a). DADO PESSOAL E DE SAÚDE (LGPD): a RLS é o que separa quem vê o quê.
 * `patients` guarda só o CLÍNICO-BÁSICO (nome, nascimento, contato): é o que o profissional vê, e só
 * dos pacientes VINCULADOS a ele (`patient_professionals`). CPF, endereço, convênio, responsável e
 * observações ficam em `patient_private` (só admin e recepção): a RLS é por linha, então o dado
 * que o profissional não pode ver é tabela própria, não coluna. Admin e recepção criam, editam e
 * inativam (`active`); só o admin remove (soft delete por `deleted_at`). Sem DELETE físico.
 */
export const patients = pgTable(
  "patients",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    fullName: text("full_name").notNull(),
    birthDate: date("birth_date", { mode: "string" }).notNull(),
    /** Só dígitos: DDD + número (10 ou 11). */
    phone: text("phone"),
    email: text("email"),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    check(
      "patients_name_check",
      sql`char_length(${table.fullName}) between 1 and 120 and ${table.fullName} ~ '^\\S(.*\\S)?$' and ${table.fullName} !~ '[\\x01-\\x1f\\x7f]'`,
    ),
    // Hoje em UTC nunca está atrás de hoje em Brasília: uma data válida digitada hoje nunca é recusada.
    check("patients_birth_date_check", sql`${table.birthDate} between date '1900-01-01' and current_date`),
    check("patients_phone_check", sql`${table.phone} is null or ${table.phone} ~ '^[0-9]{10,11}$'`),
    check(
      "patients_email_check",
      sql`${table.email} is null or (char_length(${table.email}) <= 254 and ${table.email} ~ '^[^\\s@]+@[^\\s@]+$')`,
    ),
    index("patients_name_idx").on(sql`lower(${table.fullName})`),
  ],
).enableRLS();

/** Texto opcional: nulo ou de 1 a `max` caracteres, sem espaço nas pontas nem caractere de controle. */
const optionalText = (column: AnyPgColumn, max: number) =>
  sql`${column} is null or (char_length(${column}) between 1 and ${sql.raw(String(max))} and ${column} ~ '^\\S(.*\\S)?$' and ${column} !~ '[\\x01-\\x1f\\x7f]')`;

/**
 * Dados administrativos do paciente (1:1 com `patients`): SÓ admin e recepção. CPF OU motivo de
 * não ter CPF (estrangeiro), nunca os dois nem nenhum. O CPF é único (inclusive de pacientes
 * removidos: reativar o cadastro é o caminho; o dado fica retido pela LGPD). A validade dos
 * dígitos do CPF é conferida no app (`src/lib/patients/cpf.ts`); o banco garante o formato.
 */
export const patientPrivate = pgTable(
  "patient_private",
  {
    patientId: uuid("patient_id")
      .primaryKey()
      .references(() => patients.id, { onDelete: "restrict" }),
    /** 11 dígitos. */
    cpf: text("cpf"),
    noCpfReason: text("no_cpf_reason"),
    /** 8 dígitos. */
    cep: text("cep"),
    street: text("street"),
    number: text("number"),
    complement: text("complement"),
    district: text("district"),
    city: text("city"),
    state: text("state"),
    insuranceId: uuid("insurance_id").references(() => insurances.id, { onDelete: "restrict" }),
    insuranceCard: text("insurance_card"),
    guardianName: text("guardian_name"),
    guardianRelationship: text("guardian_relationship"),
    guardianPhone: text("guardian_phone"),
    guardianCpf: text("guardian_cpf"),
    /** Observação administrativa: a tela avisa para NÃO registrar dado clínico. */
    adminNotes: text("admin_notes"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    check("patient_private_cpf_check", sql`${table.cpf} is null or ${table.cpf} ~ '^[0-9]{11}$'`),
    check("patient_private_no_cpf_reason_check", optionalText(table.noCpfReason, 200)),
    check(
      "patient_private_cpf_or_reason_check",
      sql`(${table.cpf} is not null) <> (${table.noCpfReason} is not null)`,
    ),
    check("patient_private_cep_check", sql`${table.cep} is null or ${table.cep} ~ '^[0-9]{8}$'`),
    check("patient_private_street_check", optionalText(table.street, 120)),
    check("patient_private_number_check", optionalText(table.number, 20)),
    check("patient_private_complement_check", optionalText(table.complement, 60)),
    check("patient_private_district_check", optionalText(table.district, 60)),
    check("patient_private_city_check", optionalText(table.city, 60)),
    check("patient_private_state_check", sql`${table.state} is null or ${table.state} ~ '^[A-Z]{2}$'`),
    check("patient_private_card_check", optionalText(table.insuranceCard, 40)),
    check(
      "patient_private_card_insurance_check",
      sql`${table.insuranceCard} is null or ${table.insuranceId} is not null`,
    ),
    check("patient_private_guardian_name_check", optionalText(table.guardianName, 120)),
    check("patient_private_guardian_relationship_check", optionalText(table.guardianRelationship, 40)),
    check(
      "patient_private_guardian_phone_check",
      sql`${table.guardianPhone} is null or ${table.guardianPhone} ~ '^[0-9]{10,11}$'`,
    ),
    check(
      "patient_private_guardian_cpf_check",
      sql`${table.guardianCpf} is null or ${table.guardianCpf} ~ '^[0-9]{11}$'`,
    ),
    check(
      "patient_private_admin_notes_check",
      sql`${table.adminNotes} is null or (char_length(${table.adminNotes}) between 1 and 1000 and ${table.adminNotes} ~ '^\\S(.*\\S)?$' and ${table.adminNotes} !~ '[\\x01-\\x08\\x0b\\x0c\\x0e-\\x1f\\x7f]')`,
    ),
    uniqueIndex("patient_private_cpf_uq").on(table.cpf),
    index("patient_private_insurance_idx").on(table.insuranceId),
  ],
).enableRLS();

/**
 * Vínculo paciente-profissional: é o que define "os próprios pacientes" do profissional. Um
 * paciente pode ter vários profissionais. Admin e recepção definem; a agenda (fase 2) poderá criar
 * o vínculo no primeiro agendamento. Tabela de ligação (configuração): admin e recepção apagam linhas.
 */
export const patientProfessionals = pgTable(
  "patient_professionals",
  {
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id, { onDelete: "restrict" }),
    professionalId: uuid("professional_id")
      .notNull()
      .references(() => professionals.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ name: "patient_professionals_pk", columns: [table.patientId, table.professionalId] }),
    index("patient_professionals_professional_idx").on(table.professionalId),
  ],
).enableRLS();

/**
 * Consentimentos LGPD do paciente (1B-3b): histórico SÓ DE INCLUSÃO (sem UPDATE e sem DELETE para
 * ninguém, nem o admin: a garantia é a ausência do privilégio). O estado atual de cada tipo é o
 * evento mais recente por (`occurred_on`, `created_at`); a regra mora em `src/lib/patients/consents.ts`.
 * Só admin e recepção leem e registram; o profissional nunca vê. `occurred_on` é a data REAL do
 * consentimento (pode ser anterior ao registro, ex.: papel assinado na semana passada) e a tela
 * não aceita data futura; `created_at` é quando foi registrado. `registered_by` vem de `auth.uid()`
 * e a política exige que seja o próprio usuário. A nota é texto livre: nunca vai a log nem a erro.
 */
export const patientConsents = pgTable(
  "patient_consents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id, { onDelete: "restrict" }),
    /** `data_processing` (tratamento de dados) ou `whatsapp` (mensagens por WhatsApp). */
    kind: text("kind").notNull(),
    /** `true` = concedeu; `false` = revogou. */
    granted: boolean("granted").notNull(),
    /** `patient` ou `guardian` (responsável legal). */
    givenBy: text("given_by").notNull(),
    /** `signed_paper`, `verbal` ou `digital`. */
    method: text("method").notNull(),
    occurredOn: date("occurred_on", { mode: "string" }).notNull(),
    note: text("note"),
    registeredBy: uuid("registered_by")
      .notNull()
      .default(sql`auth.uid()`)
      .references(() => profiles.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("patient_consents_kind_check", sql`${table.kind} in ('data_processing', 'whatsapp')`),
    check("patient_consents_given_by_check", sql`${table.givenBy} in ('patient', 'guardian')`),
    check("patient_consents_method_check", sql`${table.method} in ('signed_paper', 'verbal', 'digital')`),
    check(
      "patient_consents_occurred_on_check",
      sql`${table.occurredOn} between date '1900-01-01' and date '2100-12-31'`,
    ),
    check("patient_consents_note_check", optionalText(table.note, 300)),
    index("patient_consents_patient_idx").on(table.patientId, table.occurredOn, table.createdAt),
  ],
).enableRLS();

/**
 * Série de sessões (Fase 3A): a IDENTIDADE de um pacote ou recorrência (quem, com quem, qual
 * serviço). Imutável e sem o padrão guardado: as sessões são atendimentos comuns (`appointments`
 * com `series_id`), e o conflito de horário continua sendo das exclusões daquela tabela. Só admin e
 * recepção leem e criam; NENHUMA política para o profissional; sem UPDATE nem DELETE para ninguém.
 */
export const appointmentSeries = pgTable(
  "appointment_series",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    professionalId: uuid("professional_id").notNull(),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id, { onDelete: "restrict" }),
    serviceId: uuid("service_id").notNull(),
    specialty: specialty("specialty").notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .default(sql`auth.uid()`)
      .references(() => profiles.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "appointment_series_professional_fk",
      columns: [table.professionalId, table.specialty],
      foreignColumns: [professionals.id, professionals.specialty],
    }).onDelete("restrict"),
    foreignKey({
      name: "appointment_series_service_fk",
      columns: [table.serviceId, table.specialty],
      foreignColumns: [services.id, services.specialty],
    }).onDelete("restrict"),
    // Alvo da FK composta de `appointments`: o trio da série.
    unique("appointment_series_identity_uq").on(table.id, table.professionalId, table.patientId, table.serviceId),
    index("appointment_series_patient_idx").on(table.patientId),
  ],
).enableRLS();

/**
 * Atendimentos da agenda (Fase 2). Um atendimento é de UM profissional, UM paciente e UM serviço.
 * `starts_at`/`ends_at` em UTC (timestamptz), de 5 em 5 minutos e sem segundos, duração de 5 a 480
 * min. A mesma especialidade de profissional e serviço é garantida pelas FKs compostas (não há FK
 * para `professional_services`: o `updateProfessional` apaga e recria essa tabela, e uma FK
 * `restrict` quebraria a edição de profissional com atendimentos; a oferta do serviço é conferida
 * no servidor, só ao criar).
 *
 * O CONFLITO de horário é do banco: as exclusões `appointments_professional_no_overlap` e
 * `appointments_patient_no_overlap` (btree_gist, na migração SQL: o drizzle-kit não modela exclusão)
 * impedem dois atendimentos que se sobreponham para o mesmo profissional OU o mesmo paciente. Só a
 * `cancelled` libera o horário; `done` e `no_show` continuam ocupando (o histórico é verdadeiro).
 *
 * Sem DELETE para ninguém: cancelar é o jeito de "apagar" (com motivo). Status, quem mudou e quando
 * são impostos por um gatilho `BEFORE UPDATE` (o cliente não falsifica). O motivo do cancelamento é
 * texto livre: nunca vai a log, URL ou erro. O VALOR do atendimento fica em `appointment_prices`.
 */
export const appointments = pgTable(
  "appointments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    professionalId: uuid("professional_id").notNull(),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id, { onDelete: "restrict" }),
    serviceId: uuid("service_id").notNull(),
    specialty: specialty("specialty").notNull(),
    /**
     * Série a que o atendimento pertence (Fase 3A); nulo = atendimento avulso. Imutável (gatilho) e
     * sem escrita por coluna para `authenticated`: só nasce no INSERT. A FK composta abaixo faz o
     * banco garantir que toda sessão da série é do mesmo profissional, paciente e serviço.
     */
    seriesId: uuid("series_id"),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    /** `scheduled`, `confirmed`, `done`, `no_show` ou `cancelled`. */
    status: text("status").notNull().default("scheduled"),
    cancelReason: text("cancel_reason"),
    createdBy: uuid("created_by")
      .notNull()
      .default(sql`auth.uid()`)
      .references(() => profiles.id, { onDelete: "restrict" }),
    statusChangedAt: timestamp("status_changed_at", { withTimezone: true }),
    statusChangedBy: uuid("status_changed_by").references(() => profiles.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "appointments_professional_fk",
      columns: [table.professionalId, table.specialty],
      foreignColumns: [professionals.id, professionals.specialty],
    }).onDelete("restrict"),
    foreignKey({
      name: "appointments_service_fk",
      columns: [table.serviceId, table.specialty],
      foreignColumns: [services.id, services.specialty],
    }).onDelete("restrict"),
    check(
      "appointments_status_check",
      sql`${table.status} in ('scheduled', 'confirmed', 'done', 'no_show', 'cancelled')`,
    ),
    check("appointments_range_check", sql`${table.startsAt} < ${table.endsAt}`),
    check(
      "appointments_duration_check",
      sql`${table.endsAt} - ${table.startsAt} between interval '5 minutes' and interval '8 hours'`,
    ),
    // Início e fim de 5 em 5 minutos e sem segundos (os fusos do Brasil são de horas inteiras).
    check(
      "appointments_step_check",
      sql`mod(extract(epoch from ${table.startsAt}), 300) = 0 and mod(extract(epoch from ${table.endsAt}), 300) = 0`,
    ),
    check(
      "appointments_bounds_check",
      sql`${table.startsAt} >= timestamptz '2000-01-01 00:00:00+00' and ${table.endsAt} < timestamptz '2101-01-01 00:00:00+00'`,
    ),
    // Cancelada tem motivo; as demais não.
    check(
      "appointments_cancel_reason_check",
      sql`(${table.status} = 'cancelled') = (${table.cancelReason} is not null)`,
    ),
    check("appointments_cancel_reason_format_check", optionalText(table.cancelReason, 200)),
    index("appointments_starts_idx").on(table.startsAt),
    index("appointments_patient_idx").on(table.patientId, table.startsAt),
    // MATCH SIMPLE: com `series_id` nulo (avulso) a FK não confere nada.
    foreignKey({
      name: "appointments_series_fk",
      columns: [table.seriesId, table.professionalId, table.patientId, table.serviceId],
      foreignColumns: [
        appointmentSeries.id,
        appointmentSeries.professionalId,
        appointmentSeries.patientId,
        appointmentSeries.serviceId,
      ],
    }).onDelete("restrict"),
    index("appointments_series_idx").on(table.seriesId, table.startsAt),
    // Alvo da FK composta do prontuário (Fase 4A): o banco garante que a evolução tem o mesmo
    // paciente e o mesmo profissional do atendimento.
    unique("appointments_identity_uq").on(table.id, table.patientId, table.professionalId),
  ],
).enableRLS();

/**
 * Valor do atendimento, COPIADO do serviço ao agendar (convênio do paciente se houver valor, senão o
 * particular; sem nenhum, não há linha). Tabela própria e SEM política para o profissional: a RLS é
 * por linha e os três perfis são o mesmo papel de banco, então o que o profissional não pode ver
 * precisa ser outra tabela (o mesmo desenho de `service_prices`). Sem DELETE.
 */
export const appointmentPrices = pgTable(
  "appointment_prices",
  {
    appointmentId: uuid("appointment_id")
      .primaryKey()
      .references(() => appointments.id, { onDelete: "restrict" }),
    /** Nulo só quando há convênio sem valor cadastrado; o particular sempre tem valor (CHECK). */
    priceCents: integer("price_cents"),
    /** O convênio do valor copiado; nulo = particular. */
    insuranceId: uuid("insurance_id").references(() => insurances.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("appointment_prices_price_check", sql`${table.priceCents} between 0 and 10000000`),
    check(
      "appointment_prices_particular_price_check",
      sql`${table.insuranceId} is not null or ${table.priceCents} is not null`,
    ),
    index("appointment_prices_insurance_idx").on(table.insuranceId),
  ],
).enableRLS();

/**
 * Pagamento de atendimento particular (Fase 5A): um VALENDO por atendimento (nem desfeito, nem devolvido,
 * nem levado adiante por uma transferência viva: regra do gatilho de insert). Dinheiro em centavos.
 * Desfazer (`undone_*`, erro de lançamento) e devolver (`refunded_*`, devolução ao paciente) são fins
 * excludentes. `transferred_from` aponta o pagamento de origem quando o
 * valor foi levado de um atendimento cancelado para outro. Sem DELETE para ninguém. Sem política para o
 * profissional: ele nunca vê pagamento nem sabe que há cobrança.
 */
export const appointmentPayments = pgTable(
  "appointment_payments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    appointmentId: uuid("appointment_id")
      .notNull()
      .references(() => appointments.id, { onDelete: "restrict" }),
    amountCents: integer("amount_cents").notNull(),
    method: text("method").notNull(),
    paidOn: date("paid_on", { mode: "string" }).notNull(),
    transferredFrom: uuid("transferred_from").references((): AnyPgColumn => appointmentPayments.id, {
      onDelete: "restrict",
    }),
    createdBy: uuid("created_by")
      .default(sql`auth.uid()`)
      .references(() => profiles.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    undoneAt: timestamp("undone_at", { withTimezone: true }),
    undoneBy: uuid("undone_by").references(() => profiles.id, { onDelete: "restrict" }),
    refundedOn: date("refunded_on", { mode: "string" }),
    refundedAt: timestamp("refunded_at", { withTimezone: true }),
    refundedBy: uuid("refunded_by").references(() => profiles.id, { onDelete: "restrict" }),
  },
  (table) => [
    check("appointment_payments_amount_check", sql`${table.amountCents} between 1 and 10000000`),
    check(
      "appointment_payments_method_check",
      sql`${table.method} in ('cash', 'pix', 'debit_card', 'credit_card')`,
    ),
    check("appointment_payments_paid_on_check", sql`${table.paidOn} between '2000-01-01' and '2100-12-31'`),
    check("appointment_payments_undone_check", sql`(${table.undoneAt} is null) = (${table.undoneBy} is null)`),
    check(
      "appointment_payments_refunded_check",
      sql`(${table.refundedAt} is null) = (${table.refundedBy} is null) and (${table.refundedAt} is null) = (${table.refundedOn} is null)`,
    ),
    // No máximo um fim: ou foi desfeito, ou foi devolvido.
    check("appointment_payments_one_end_check", sql`${table.undoneAt} is null or ${table.refundedAt} is null`),
    check("appointment_payments_transfer_self_check", sql`${table.transferredFrom} is distinct from ${table.id}`),
    // "Um pagamento valendo por atendimento" é do gatilho de insert (0047), não de índice único: a origem
    // de uma transferência continua aberta no atendimento antigo e este pode voltar a ser cobrado.
    index("appointment_payments_appointment_idx").on(table.appointmentId),
    // Uma origem só alimenta um destino vivo.
    uniqueIndex("appointment_payments_transfer_uq")
      .on(table.transferredFrom)
      .where(sql`${table.transferredFrom} is not null and ${table.undoneAt} is null`),
    index("appointment_payments_paid_on_idx").on(table.paidOn),
  ],
).enableRLS();

export const waitlistStatus = pgEnum("waitlist_status", ["waiting", "fulfilled", "removed"]);

export type WaitlistStatus = (typeof waitlistStatus.enumValues)[number];

/**
 * Lista de espera (Fase 3B): quem aguarda vaga para um SERVIÇO, com profissional e preferência de
 * dias e horários opcionais. Só admin e recepção leem e gravam; NENHUMA política para o profissional
 * (a espera é gestão da recepção). Sem DELETE para ninguém: tirar da espera é `removed`; atender é
 * `fulfilled` (com o `appointment_id` do atendimento criado). Paciente e serviço são imutáveis (para
 * mudar, tira-se e põe-se de novo); a preferência só muda enquanto `waiting`.
 *
 * `professional_id` nulo = qualquer profissional que ofereça o serviço (a oferta é conferida no
 * servidor, como em `appointments`); a FK composta garante a mesma especialidade e, com nulo, não
 * confere nada (MATCH SIMPLE). `weekdays` vazio = qualquer dia (0 = domingo a 6); faixa nula =
 * qualquer horário (minutos desde a meia-noite de Brasília, fim até 1440). A nota é texto livre:
 * nunca vai a log, URL ou erro. Quem encerrou e quando (`closed_*`) vêm de um gatilho, não do cliente.
 */
export const waitlistEntries = pgTable(
  "waitlist_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id, { onDelete: "restrict" }),
    serviceId: uuid("service_id").notNull(),
    professionalId: uuid("professional_id"),
    specialty: specialty("specialty").notNull(),
    weekdays: smallint("weekdays").array().notNull().default(sql`'{}'::smallint[]`),
    startMinute: smallint("start_minute"),
    endMinute: smallint("end_minute"),
    note: text("note"),
    status: waitlistStatus("status").notNull().default("waiting"),
    appointmentId: uuid("appointment_id").references(() => appointments.id, { onDelete: "restrict" }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closedBy: uuid("closed_by").references(() => profiles.id, { onDelete: "restrict" }),
    createdBy: uuid("created_by")
      .notNull()
      .default(sql`auth.uid()`)
      .references(() => profiles.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "waitlist_entries_service_fk",
      columns: [table.serviceId, table.specialty],
      foreignColumns: [services.id, services.specialty],
    }).onDelete("restrict"),
    foreignKey({
      name: "waitlist_entries_professional_fk",
      columns: [table.professionalId, table.specialty],
      foreignColumns: [professionals.id, professionals.specialty],
    }).onDelete("restrict"),
    check(
      "waitlist_entries_weekdays_check",
      sql`coalesce(array_ndims(${table.weekdays}), 1) = 1 and cardinality(${table.weekdays}) <= 7 and ${table.weekdays} <@ array[0,1,2,3,4,5,6]::smallint[]`,
    ),
    check(
      "waitlist_entries_window_check",
      sql`(${table.startMinute} is null and ${table.endMinute} is null) or (${table.startMinute} is not null and ${table.endMinute} is not null and ${table.startMinute} between 0 and 1435 and ${table.endMinute} between 5 and 1440 and ${table.startMinute} < ${table.endMinute} and ${table.startMinute} % 5 = 0 and ${table.endMinute} % 5 = 0)`,
    ),
    check("waitlist_entries_note_check", optionalText(table.note, 200)),
    // Atendida ⇔ aponta para o atendimento; aberta ⇔ sem data de encerramento.
    check("waitlist_entries_fulfilled_check", sql`(${table.status} = 'fulfilled') = (${table.appointmentId} is not null)`),
    check("waitlist_entries_closed_check", sql`(${table.status} = 'waiting') = (${table.closedAt} is null)`),
    // Quem encerrou e quando andam juntos.
    check("waitlist_entries_closed_by_check", sql`(${table.closedAt} is null) = (${table.closedBy} is null)`),
    // Um atendimento atende UMA espera só.
    uniqueIndex("waitlist_entries_appointment_uq")
      .on(table.appointmentId)
      .where(sql`${table.appointmentId} is not null`),
    // Uma espera ABERTA por paciente, serviço e profissional ("qualquer" conta como um só).
    uniqueIndex("waitlist_entries_open_uq")
      .on(table.patientId, table.serviceId, sql`coalesce(${table.professionalId}, '00000000-0000-0000-0000-000000000000'::uuid)`)
      .where(sql`${table.status} = 'waiting'`),
    index("waitlist_entries_status_idx").on(table.status, table.createdAt),
    index("waitlist_entries_patient_idx").on(table.patientId),
  ],
).enableRLS();

export const clinicalNoteStatus = pgEnum("clinical_note_status", ["draft", "finalized"]);

export type ClinicalNoteStatus = (typeof clinicalNoteStatus.enumValues)[number];

export const clinicalAccessAction = pgEnum("clinical_access_action", [
  "read_note",
  "read_history",
  "create_note",
  "update_draft",
  "finalize",
  "add_addendum",
  "upload_attachment",
  "read_attachment",
  "remove_attachment",
]);

export type ClinicalAccessAction = (typeof clinicalAccessAction.enumValues)[number];

/** Texto clínico: de 1 a `max` caracteres, com algum não-espaço e sem controle (exceto tab e quebras de linha). */
const clinicalText = (column: AnyPgColumn, max: number) =>
  sql`char_length(${column}) between 1 and ${sql.raw(String(max))} and ${column} ~ '\\S' and ${column} !~ '[\\x01-\\x08\\x0b\\x0c\\x0e-\\x1f\\x7f]'`;

/**
 * Evolução clínica (Fase 4A): UMA por atendimento Realizado, escrita pelo profissional do atendimento.
 * DADO DE SAÚDE SENSÍVEL (LGPD): só o AUTOR e o admin leem; recepção sem política; o texto nunca vai
 * a log, URL ou erro. `draft` é editável pelo autor; `finalized` é TRANCADA por gatilho (nem o autor
 * altera: correção só por adendo). `finalized_*` vêm do banco. Sem DELETE para ninguém. A linha só
 * nasce no primeiro salvamento com texto (nunca há rascunho vazio). A FK composta garante que o
 * paciente e o profissional são os do atendimento.
 */
export const clinicalNotes = pgTable(
  "clinical_notes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    appointmentId: uuid("appointment_id").notNull(),
    patientId: uuid("patient_id").notNull(),
    professionalId: uuid("professional_id").notNull(),
    body: text("body").notNull(),
    status: clinicalNoteStatus("status").notNull().default("draft"),
    finalizedAt: timestamp("finalized_at", { withTimezone: true }),
    finalizedBy: uuid("finalized_by").references(() => profiles.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "clinical_notes_appointment_fk",
      columns: [table.appointmentId, table.patientId, table.professionalId],
      foreignColumns: [appointments.id, appointments.patientId, appointments.professionalId],
    }).onDelete("restrict"),
    // Uma evolução por atendimento (o complemento é adendo).
    unique("clinical_notes_appointment_uq").on(table.appointmentId),
    check("clinical_notes_body_check", clinicalText(table.body, 20_000)),
    // Finalizada ⇔ tem data e quem finalizou.
    check("clinical_notes_finalized_check", sql`(${table.status} = 'finalized') = (${table.finalizedAt} is not null)`),
    check("clinical_notes_finalized_by_check", sql`(${table.finalizedAt} is null) = (${table.finalizedBy} is null)`),
    index("clinical_notes_patient_idx").on(table.patientId, table.createdAt),
    index("clinical_notes_professional_idx").on(table.professionalId),
  ],
).enableRLS();

/**
 * Adendo: correção ou complemento de uma evolução JÁ FINALIZADA (o original fica intacto). Só
 * `SELECT` e `INSERT`; `created_by` e `created_at` vêm do banco. Mesmo sigilo da evolução.
 */
export const clinicalNoteAddenda = pgTable(
  "clinical_note_addenda",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    noteId: uuid("note_id")
      .notNull()
      .references(() => clinicalNotes.id, { onDelete: "restrict" }),
    body: text("body").notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .default(sql`auth.uid()`)
      .references(() => profiles.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("clinical_note_addenda_body_check", clinicalText(table.body, 20_000)),
    index("clinical_note_addenda_note_idx").on(table.noteId, table.createdAt),
  ],
).enableRLS();

/**
 * Anexo clínico (Fase 4B-1): exame, foto ou PDF que o PROFISSIONAL anexa a um paciente (com atendimento
 * Realizado opcional). DADO DE SAÚDE SENSÍVEL: mesmo sigilo da evolução (só o AUTOR e o admin leem;
 * recepção sem política). O arquivo em si fica no Storage (bucket privado `clinical-attachments`),
 * no caminho `storage_path` (só UUID, sem dado pessoal); aqui ficam os metadados. `original_name` é
 * texto de exibição e é sensível (pode dizer o exame): nunca em log, URL ou erro. Remover é LÓGICO
 * (`removed_*`, só o autor, uma vez): o arquivo nunca é apagado do Storage. Sem DELETE para ninguém.
 * `professional_id` é o autor; a FK composta (só vale com atendimento informado) garante que o
 * atendimento é do mesmo paciente e do mesmo profissional.
 */
export const clinicalAttachments = pgTable(
  "clinical_attachments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id, { onDelete: "restrict" }),
    professionalId: uuid("professional_id")
      .notNull()
      .references(() => professionals.id, { onDelete: "restrict" }),
    appointmentId: uuid("appointment_id"),
    storagePath: text("storage_path").notNull(),
    originalName: text("original_name").notNull(),
    contentType: text("content_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    sha256: text("sha256").notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .default(sql`auth.uid()`)
      .references(() => profiles.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    removedBy: uuid("removed_by").references(() => profiles.id, { onDelete: "restrict" }),
  },
  (table) => [
    foreignKey({
      name: "clinical_attachments_appointment_fk",
      columns: [table.appointmentId, table.patientId, table.professionalId],
      foreignColumns: [appointments.id, appointments.patientId, appointments.professionalId],
    }).onDelete("restrict"),
    unique("clinical_attachments_storage_path_uq").on(table.storagePath),
    check(
      "clinical_attachments_storage_path_check",
      sql`${table.storagePath} ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'`,
    ),
    check(
      "clinical_attachments_name_check",
      sql`char_length(${table.originalName}) between 1 and 120 and ${table.originalName} ~ '\\S' and ${table.originalName} !~ '[\\x01-\\x1f\\x7f]'`,
    ),
    check(
      "clinical_attachments_type_check",
      sql`${table.contentType} in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')`,
    ),
    check("clinical_attachments_size_check", sql`${table.sizeBytes} between 1 and 4194304`),
    check("clinical_attachments_sha256_check", sql`${table.sha256} ~ '^[0-9a-f]{64}$'`),
    check("clinical_attachments_removed_check", sql`(${table.removedAt} is null) = (${table.removedBy} is null)`),
    index("clinical_attachments_patient_idx").on(table.patientId, table.createdAt),
    index("clinical_attachments_professional_idx").on(table.professionalId),
    // O mesmo arquivo (mesmo conteúdo) não é anexado duas vezes ao mesmo paciente pelo mesmo autor
    // enquanto o primeiro não foi removido: pega o duplo clique e a corrida de envios iguais.
    uniqueIndex("clinical_attachments_dedupe_uq")
      .on(table.patientId, table.professionalId, table.sha256)
      .where(sql`${table.removedAt} is null`),
  ],
).enableRLS();

/**
 * Log de acesso ao prontuário: SÓ de inclusão (sem UPDATE nem DELETE para ninguém) e legível só pelo
 * admin. Guarda QUEM, QUANDO, QUAL AÇÃO e qual paciente/evolução; NUNCA o texto. `user_id` e `role`
 * vêm do banco (a política confere), não do cliente.
 */
export const clinicalAccessLog = pgTable(
  "clinical_access_log",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    userId: uuid("user_id")
      .notNull()
      .default(sql`auth.uid()`)
      .references(() => profiles.id, { onDelete: "restrict" }),
    role: userRole("role")
      .notNull()
      .default(sql`app.current_app_role()`),
    action: clinicalAccessAction("action").notNull(),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id, { onDelete: "restrict" }),
    noteId: uuid("note_id").references(() => clinicalNotes.id, { onDelete: "restrict" }),
    /** Anexo clínico (4B-1): só nas ações de anexo. */
    attachmentId: uuid("attachment_id").references(() => clinicalAttachments.id, { onDelete: "restrict" }),
  },
  (table) => [
    // Cada ação aponta para o que precisa: o histórico, para nada; as de evolução, para a evolução; as
    // de anexo, para o anexo. (`::text` porque um valor de enum recém-criado não pode ser usado na
    // mesma transação da migração que o cria.)
    check(
      "clinical_access_log_target_check",
      sql`(${table.action}::text = 'read_history' and ${table.noteId} is null and ${table.attachmentId} is null)
        or (${table.action}::text in ('read_note', 'create_note', 'update_draft', 'finalize', 'add_addendum') and ${table.noteId} is not null and ${table.attachmentId} is null)
        or (${table.action}::text in ('upload_attachment', 'read_attachment', 'remove_attachment') and ${table.attachmentId} is not null and ${table.noteId} is null)`,
    ),
    index("clinical_access_log_patient_idx").on(table.patientId, table.at),
    index("clinical_access_log_at_idx").on(table.at),
  ],
).enableRLS();
