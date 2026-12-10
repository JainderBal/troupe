CREATE TABLE "settle_up_reminders" (
	"project_id" uuid NOT NULL,
	"source_key" text NOT NULL,
	"month" text NOT NULL,
	"user_id" uuid NOT NULL,
	"reminded_at" timestamp with time zone NOT NULL,
	CONSTRAINT "settle_up_reminders_pkey" PRIMARY KEY("project_id","source_key","month")
);
--> statement-breakpoint
CREATE TABLE "settle_ups" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"source_key" text NOT NULL,
	"month" text NOT NULL,
	"amount_cents" bigint NOT NULL,
	"currency" text NOT NULL,
	"links" text[] NOT NULL,
	"asset_ids" uuid[] NOT NULL,
	"note" text,
	"status" text NOT NULL,
	"declared_by" uuid NOT NULL,
	"declared_at" timestamp with time zone NOT NULL,
	"pay_attempts" integer NOT NULL,
	"checkout_session_id" text,
	"checkout_expires_at" timestamp with time zone,
	"payment_intent_id" text,
	"paid_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "settle_ups_status_check" CHECK ("settle_ups"."status" in ('declared', 'paid', 'cancelled')),
	CONSTRAINT "settle_ups_source_key_check" CHECK (char_length("settle_ups"."source_key") between 1 and 64),
	CONSTRAINT "settle_ups_month_check" CHECK ("settle_ups"."month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "settle_ups_amount_check" CHECK ("settle_ups"."amount_cents" = 0 or "settle_ups"."amount_cents" between 100 and 10000000),
	CONSTRAINT "settle_ups_currency_check" CHECK ("settle_ups"."currency" in ('usd', 'cad', 'eur', 'gbp', 'aud')),
	CONSTRAINT "settle_ups_evidence_check" CHECK (cardinality("settle_ups"."links") <= 5 and cardinality("settle_ups"."asset_ids") <= 5),
	CONSTRAINT "settle_ups_note_check" CHECK (char_length("settle_ups"."note") between 1 and 2000),
	CONSTRAINT "settle_ups_checkout_check" CHECK ("settle_ups"."pay_attempts" >= 0
        and ("settle_ups"."checkout_session_id" is null) = ("settle_ups"."checkout_expires_at" is null)
        and ("settle_ups"."checkout_session_id" is null or "settle_ups"."checkout_session_id" like 'cs_%')
        and ("settle_ups"."payment_intent_id" is null or "settle_ups"."payment_intent_id" like 'pi_%')),
	CONSTRAINT "settle_ups_state_check" CHECK (("settle_ups"."status" = 'paid') = ("settle_ups"."paid_at" is not null)
        and ("settle_ups"."status" = 'cancelled') = ("settle_ups"."cancelled_at" is not null)
        and ("settle_ups"."payment_intent_id" is null or "settle_ups"."status" = 'paid')
        and ("settle_ups"."status" <> 'paid' or "settle_ups"."amount_cents" = 0
          or "settle_ups"."payment_intent_id" is not null)
        and ("settle_ups"."amount_cents" > 0 or ("settle_ups"."status" = 'paid'
          and "settle_ups"."payment_intent_id" is null and "settle_ups"."checkout_session_id" is null)))
);
--> statement-breakpoint
ALTER TABLE "notification_prefs" DROP CONSTRAINT "notification_prefs_type_check";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_type_check";--> statement-breakpoint
ALTER TABLE "settle_up_reminders" ADD CONSTRAINT "settle_up_reminders_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settle_up_reminders" ADD CONSTRAINT "settle_up_reminders_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settle_ups" ADD CONSTRAINT "settle_ups_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settle_ups" ADD CONSTRAINT "settle_ups_declared_by_users_id_fk" FOREIGN KEY ("declared_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "settle_ups_project_id_declared_at_id_idx" ON "settle_ups" USING btree ("project_id","declared_at","id");--> statement-breakpoint
CREATE INDEX "settle_ups_project_id_source_key_month_idx" ON "settle_ups" USING btree ("project_id","source_key","month");--> statement-breakpoint
CREATE UNIQUE INDEX "settle_ups_open_key" ON "settle_ups" USING btree ("project_id","source_key","month") WHERE "settle_ups"."status" = 'declared';--> statement-breakpoint
ALTER TABLE "notification_prefs" ADD CONSTRAINT "notification_prefs_type_check" CHECK ("notification_prefs"."type" in ('invitation_received', 'invitation_suggested', 'mentioned', 'task_assigned', 'terms_waiting', 'application_received', 'application_declined', 'application_accepted', 'release_day', 'submission_approved', 'changes_requested', 'reconciliation_mismatch', 'payout_account_needed', 'campaign_ended', 'cancel_requested', 'project_cancelled', 'ship_by_warning', 'contribution_requested', 'contribution_reminder', 'cost_release_held', 'cost_receipt_overdue', 'payout_proposed', 'payout_held', 'settle_up_due'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_type_check" CHECK ("notifications"."type" in ('invitation_received', 'invitation_suggested', 'mentioned', 'task_assigned', 'terms_waiting', 'application_received', 'application_declined', 'application_accepted', 'release_day', 'submission_approved', 'changes_requested', 'reconciliation_mismatch', 'payout_account_needed', 'campaign_ended', 'cancel_requested', 'project_cancelled', 'ship_by_warning', 'contribution_requested', 'contribution_reminder', 'cost_release_held', 'cost_receipt_overdue', 'payout_proposed', 'payout_held', 'settle_up_due'));