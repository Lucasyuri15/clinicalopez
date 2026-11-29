CREATE TABLE "appointment_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"appointment_id" uuid NOT NULL,
	"amount_cents" integer NOT NULL,
	"method" text NOT NULL,
	"paid_on" date NOT NULL,
	"transferred_from" uuid,
	"created_by" uuid DEFAULT auth.uid(),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"undone_at" timestamp with time zone,
	"undone_by" uuid,
	"refunded_on" date,
	"refunded_at" timestamp with time zone,
	"refunded_by" uuid,
	CONSTRAINT "appointment_payments_amount_check" CHECK ("appointment_payments"."amount_cents" between 1 and 10000000),
	CONSTRAINT "appointment_payments_method_check" CHECK ("appointment_payments"."method" in ('cash', 'pix', 'debit_card', 'credit_card')),
	CONSTRAINT "appointment_payments_paid_on_check" CHECK ("appointment_payments"."paid_on" between '2000-01-01' and '2100-12-31'),
	CONSTRAINT "appointment_payments_undone_check" CHECK (("appointment_payments"."undone_at" is null) = ("appointment_payments"."undone_by" is null)),
	CONSTRAINT "appointment_payments_refunded_check" CHECK (("appointment_payments"."refunded_at" is null) = ("appointment_payments"."refunded_by" is null) and ("appointment_payments"."refunded_at" is null) = ("appointment_payments"."refunded_on" is null)),
	CONSTRAINT "appointment_payments_one_end_check" CHECK ("appointment_payments"."undone_at" is null or "appointment_payments"."refunded_at" is null),
	CONSTRAINT "appointment_payments_transfer_self_check" CHECK ("appointment_payments"."transferred_from" is distinct from "appointment_payments"."id")
);
--> statement-breakpoint
ALTER TABLE "appointment_payments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "appointment_prices" ALTER COLUMN "price_cents" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "appointment_payments" ADD CONSTRAINT "appointment_payments_appointment_id_appointments_id_fk" FOREIGN KEY ("appointment_id") REFERENCES "public"."appointments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointment_payments" ADD CONSTRAINT "appointment_payments_transferred_from_appointment_payments_id_fk" FOREIGN KEY ("transferred_from") REFERENCES "public"."appointment_payments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointment_payments" ADD CONSTRAINT "appointment_payments_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointment_payments" ADD CONSTRAINT "appointment_payments_undone_by_profiles_id_fk" FOREIGN KEY ("undone_by") REFERENCES "public"."profiles"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointment_payments" ADD CONSTRAINT "appointment_payments_refunded_by_profiles_id_fk" FOREIGN KEY ("refunded_by") REFERENCES "public"."profiles"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "appointment_payments_open_uq" ON "appointment_payments" USING btree ("appointment_id") WHERE "appointment_payments"."undone_at" is null and "appointment_payments"."refunded_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "appointment_payments_transfer_uq" ON "appointment_payments" USING btree ("transferred_from") WHERE "appointment_payments"."transferred_from" is not null and "appointment_payments"."undone_at" is null;--> statement-breakpoint
CREATE INDEX "appointment_payments_paid_on_idx" ON "appointment_payments" USING btree ("paid_on");--> statement-breakpoint
ALTER TABLE "appointment_prices" ADD CONSTRAINT "appointment_prices_particular_price_check" CHECK ("appointment_prices"."insurance_id" is not null or "appointment_prices"."price_cents" is not null);