CREATE TABLE "income" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"source_key" text NOT NULL,
	"origin_id" uuid,
	"ref_code" text,
	"payment_intent_id" text NOT NULL,
	"charge_id" text NOT NULL,
	"amount_cents" bigint NOT NULL,
	"currency" text NOT NULL,
	"balance_transaction_id" text,
	"gross_cents" bigint,
	"fee_cents" bigint,
	"net_cents" bigint,
	"settled_currency" text,
	"refunded_cents" bigint NOT NULL,
	"dispute_status" text,
	"status" text NOT NULL,
	"agreement_version" integer,
	"payer_email" text,
	"payer_country" text,
	"paid_at" timestamp with time zone NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "income_kind_check" CHECK ("income"."kind" in ('pledge', 'sale', 'settle_up')),
	CONSTRAINT "income_status_check" CHECK ("income"."status" in ('pending_fee', 'recorded', 'partially_refunded', 'refunded', 'disputed')),
	CONSTRAINT "income_source_key_check" CHECK (char_length("income"."source_key") between 1 and 64),
	CONSTRAINT "income_ref_code_check" CHECK ("income"."ref_code" ~ '^[2-9A-HJKMNP-TV-Z]{8}$'),
	CONSTRAINT "income_payment_intent_id_check" CHECK ("income"."payment_intent_id" ~ '^pi_[A-Za-z0-9_]+$'),
	CONSTRAINT "income_charge_id_check" CHECK ("income"."charge_id" ~ '^(ch|py)_[A-Za-z0-9_]+$'),
	CONSTRAINT "income_currency_check" CHECK ("income"."currency" in ('usd', 'cad', 'eur', 'gbp', 'aud')),
	CONSTRAINT "income_amount_check" CHECK ("income"."amount_cents" > 0),
	CONSTRAINT "income_refunded_check" CHECK ("income"."refunded_cents" between 0 and "income"."amount_cents"),
	CONSTRAINT "income_settlement_check" CHECK (("income"."balance_transaction_id" is null) = ("income"."status" = 'pending_fee')
        and ("income"."gross_cents" is null) = ("income"."balance_transaction_id" is null)
        and ("income"."fee_cents" is null) = ("income"."balance_transaction_id" is null)
        and ("income"."net_cents" is null) = ("income"."balance_transaction_id" is null)
        and ("income"."settled_currency" is null) = ("income"."balance_transaction_id" is null)),
	CONSTRAINT "income_balance_transaction_id_check" CHECK ("income"."balance_transaction_id" ~ '^txn_[A-Za-z0-9_]+$'),
	CONSTRAINT "income_net_check" CHECK ("income"."net_cents" = "income"."gross_cents" - "income"."fee_cents"),
	CONSTRAINT "income_settled_currency_check" CHECK ("income"."settled_currency" in ('usd', 'cad', 'eur', 'gbp', 'aud')),
	CONSTRAINT "income_dispute_status_check" CHECK (char_length("income"."dispute_status") between 1 and 64),
	CONSTRAINT "income_agreement_version_check" CHECK ("income"."agreement_version" >= 1),
	CONSTRAINT "income_payer_email_check" CHECK (char_length("income"."payer_email") between 3 and 512),
	CONSTRAINT "income_payer_country_check" CHECK ("income"."payer_country" ~ '^[A-Z]{2}$')
);
--> statement-breakpoint
CREATE TABLE "ledger_entries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"cents" bigint NOT NULL,
	"currency" text NOT NULL,
	"income_id" uuid,
	"member_id" uuid,
	"balance_transaction_id" text,
	"occurred_at" timestamp with time zone NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL,
	CONSTRAINT "ledger_entries_kind_check" CHECK ("ledger_entries"."kind" in ('income', 'fee', 'refund', 'refund_fee', 'refund_reversal', 'dispute', 'dispute_reversal', 'dispute_fee', 'cost_contribution', 'cost_release', 'cost_repaid', 'transfer', 'transfer_reversal')),
	CONSTRAINT "ledger_entries_cents_check" CHECK ("ledger_entries"."cents" <> 0),
	CONSTRAINT "ledger_entries_currency_check" CHECK ("ledger_entries"."currency" in ('usd', 'cad', 'eur', 'gbp', 'aud')),
	CONSTRAINT "ledger_entries_balance_transaction_id_check" CHECK ("ledger_entries"."balance_transaction_id" ~ '^txn_[A-Za-z0-9_]+$')
);
--> statement-breakpoint
CREATE TABLE "reconciliations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"requested_by" uuid,
	"window_start" timestamp with time zone NOT NULL,
	"window_end" timestamp with time zone NOT NULL,
	"checked" integer NOT NULL,
	"recorded" integer NOT NULL,
	"mismatches" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "reconciliations_window_check" CHECK ("reconciliations"."window_start" < "reconciliations"."window_end"),
	CONSTRAINT "reconciliations_counts_check" CHECK ("reconciliations"."recorded" >= 0 and "reconciliations"."recorded" <= "reconciliations"."checked"),
	CONSTRAINT "reconciliations_mismatches_check" CHECK (jsonb_typeof("reconciliations"."mismatches") = 'array' and jsonb_array_length("reconciliations"."mismatches") <= 100)
);
--> statement-breakpoint
ALTER TABLE "notification_prefs" DROP CONSTRAINT "notification_prefs_type_check";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_type_check";--> statement-breakpoint
ALTER TABLE "income" ADD CONSTRAINT "income_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_income_id_income_id_fk" FOREIGN KEY ("income_id") REFERENCES "public"."income"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_member_id_users_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliations" ADD CONSTRAINT "reconciliations_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliations" ADD CONSTRAINT "reconciliations_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "income_payment_intent_id_key" ON "income" USING btree ("payment_intent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "income_charge_id_key" ON "income" USING btree ("charge_id");--> statement-breakpoint
CREATE INDEX "income_project_paid_at_idx" ON "income" USING btree ("project_id","paid_at","id");--> statement-breakpoint
CREATE INDEX "ledger_entries_project_occurred_at_idx" ON "ledger_entries" USING btree ("project_id","occurred_at","id");--> statement-breakpoint
CREATE INDEX "ledger_entries_income_id_idx" ON "ledger_entries" USING btree ("income_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_entries_balance_transaction_kind_key" ON "ledger_entries" USING btree ("balance_transaction_id","kind");--> statement-breakpoint
CREATE INDEX "reconciliations_project_created_at_idx" ON "reconciliations" USING btree ("project_id","created_at","id");--> statement-breakpoint
ALTER TABLE "notification_prefs" ADD CONSTRAINT "notification_prefs_type_check" CHECK ("notification_prefs"."type" in ('invitation_received', 'invitation_suggested', 'mentioned', 'task_assigned', 'terms_waiting', 'application_received', 'application_declined', 'application_accepted', 'release_day', 'submission_approved', 'changes_requested', 'reconciliation_mismatch'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_type_check" CHECK ("notifications"."type" in ('invitation_received', 'invitation_suggested', 'mentioned', 'task_assigned', 'terms_waiting', 'application_received', 'application_declined', 'application_accepted', 'release_day', 'submission_approved', 'changes_requested', 'reconciliation_mismatch'));--> statement-breakpoint
-- Written by hand: the ledger is append-only (#39), so a correction is a new entry. Updates and
-- deletes are refused; TRUNCATE, which only a test or an operator runs, still empties it.
CREATE FUNCTION "refuse_ledger_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'the ledger is append-only: % rows are never changed or deleted', TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END
$$;--> statement-breakpoint
CREATE TRIGGER "ledger_entries_append_only" BEFORE UPDATE OR DELETE ON "ledger_entries" FOR EACH ROW EXECUTE FUNCTION "refuse_ledger_change"();
