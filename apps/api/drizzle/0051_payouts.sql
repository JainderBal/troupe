CREATE TABLE "payout_approvals" (
	"payout_id" uuid NOT NULL,
	"statement_version" integer NOT NULL,
	"user_id" uuid NOT NULL,
	"approved_at" timestamp with time zone NOT NULL,
	CONSTRAINT "payout_approvals_pkey" PRIMARY KEY("payout_id","statement_version","user_id")
);
--> statement-breakpoint
CREATE TABLE "payout_unwinds" (
	"id" uuid PRIMARY KEY NOT NULL,
	"payout_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"income_id" uuid NOT NULL,
	"currency" text NOT NULL,
	"cents" bigint NOT NULL,
	"lines" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "payout_unwinds_currency_check" CHECK ("payout_unwinds"."currency" in ('usd', 'cad', 'eur', 'gbp', 'aud')),
	CONSTRAINT "payout_unwinds_cents_check" CHECK ("payout_unwinds"."cents" > 0)
);
--> statement-breakpoint
CREATE TABLE "payouts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"currency" text NOT NULL,
	"status" text NOT NULL,
	"statement_version" integer NOT NULL,
	"statement" jsonb NOT NULL,
	"proposed_by" uuid,
	"declined_by" uuid,
	"comment" text,
	"approved_at" timestamp with time zone,
	"declined_at" timestamp with time zone,
	"paid_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "payouts_status_check" CHECK ("payouts"."status" in ('proposed', 'approved', 'paying', 'paid', 'declined')),
	CONSTRAINT "payouts_currency_check" CHECK ("payouts"."currency" in ('usd', 'cad', 'eur', 'gbp', 'aud')),
	CONSTRAINT "payouts_number_check" CHECK ("payouts"."number" >= 1),
	CONSTRAINT "payouts_statement_version_check" CHECK ("payouts"."statement_version" >= 1),
	CONSTRAINT "payouts_approved_check" CHECK (("payouts"."status" in ('approved', 'paying', 'paid')) = ("payouts"."approved_at" is not null)
        and ("payouts"."status" = 'paid') = ("payouts"."paid_at" is not null)),
	CONSTRAINT "payouts_declined_check" CHECK (("payouts"."status" = 'declined') = ("payouts"."declined_at" is not null)
        and ("payouts"."declined_at" is null) = ("payouts"."declined_by" is null)
        and ("payouts"."declined_at" is null) = ("payouts"."comment" is null)
        and ("payouts"."comment" is null or char_length("payouts"."comment") between 1 and 1000)),
	CONSTRAINT "payouts_updated_at_check" CHECK ("payouts"."updated_at" >= "payouts"."created_at")
);
--> statement-breakpoint
CREATE TABLE "transfer_reversals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"unwind_id" uuid NOT NULL,
	"payout_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"transfer_id" uuid,
	"currency" text NOT NULL,
	"cents" bigint NOT NULL,
	"reversed_cents" bigint NOT NULL,
	"carried_cents" bigint NOT NULL,
	"stripe_reversal_id" text,
	"status" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "transfer_reversals_status_check" CHECK ("transfer_reversals"."status" in ('pending', 'reversed', 'carried')),
	CONSTRAINT "transfer_reversals_currency_check" CHECK ("transfer_reversals"."currency" in ('usd', 'cad', 'eur', 'gbp', 'aud')),
	CONSTRAINT "transfer_reversals_cents_check" CHECK ("transfer_reversals"."cents" > 0
        and "transfer_reversals"."reversed_cents" >= 0 and "transfer_reversals"."carried_cents" >= 0
        and (("transfer_reversals"."status" = 'pending' and "transfer_reversals"."reversed_cents" = 0 and "transfer_reversals"."carried_cents" = 0)
          or ("transfer_reversals"."status" <> 'pending'
            and "transfer_reversals"."reversed_cents" + "transfer_reversals"."carried_cents" = "transfer_reversals"."cents"
            and ("transfer_reversals"."status" = 'carried') = ("transfer_reversals"."carried_cents" > 0)))),
	CONSTRAINT "transfer_reversals_stripe_reversal_id_check" CHECK ("transfer_reversals"."stripe_reversal_id" ~ '^trr_[A-Za-z0-9_]+$'),
	CONSTRAINT "transfer_reversals_updated_at_check" CHECK ("transfer_reversals"."updated_at" >= "transfer_reversals"."created_at")
);
--> statement-breakpoint
CREATE TABLE "transfers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"payout_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"membership_id" uuid NOT NULL,
	"amount_cents" bigint NOT NULL,
	"cost_repaid_cents" bigint NOT NULL,
	"currency" text NOT NULL,
	"status" text NOT NULL,
	"stripe_transfer_id" text,
	"reversed_cents" bigint NOT NULL,
	"last_error" text,
	"sending_at" timestamp with time zone,
	"held_reminded_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "transfers_status_check" CHECK ("transfers"."status" in ('held', 'pending', 'sent', 'failed', 'reversed', 'partially_reversed')),
	CONSTRAINT "transfers_currency_check" CHECK ("transfers"."currency" in ('usd', 'cad', 'eur', 'gbp', 'aud')),
	CONSTRAINT "transfers_amount_check" CHECK ("transfers"."amount_cents" >= 0 and "transfers"."cost_repaid_cents" between 0 and "transfers"."amount_cents"),
	CONSTRAINT "transfers_sent_check" CHECK (("transfers"."status" in ('sent', 'reversed', 'partially_reversed'))
          = ("transfers"."stripe_transfer_id" is not null)
        and ("transfers"."stripe_transfer_id" is null) = ("transfers"."sent_at" is null)
        and "transfers"."reversed_cents" between 0 and "transfers"."amount_cents"
        and ("transfers"."stripe_transfer_id" is not null or "transfers"."reversed_cents" = 0)),
	CONSTRAINT "transfers_stripe_transfer_id_check" CHECK ("transfers"."stripe_transfer_id" ~ '^tr_[A-Za-z0-9_]+$'),
	CONSTRAINT "transfers_last_error_check" CHECK ("transfers"."last_error" is null or char_length("transfers"."last_error") between 1 and 1000),
	CONSTRAINT "transfers_updated_at_check" CHECK ("transfers"."updated_at" >= "transfers"."created_at")
);
--> statement-breakpoint
ALTER TABLE "notification_prefs" DROP CONSTRAINT "notification_prefs_type_check";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_type_check";--> statement-breakpoint
ALTER TABLE "payout_approvals" ADD CONSTRAINT "payout_approvals_payout_id_payouts_id_fk" FOREIGN KEY ("payout_id") REFERENCES "public"."payouts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payout_approvals" ADD CONSTRAINT "payout_approvals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payout_unwinds" ADD CONSTRAINT "payout_unwinds_payout_id_payouts_id_fk" FOREIGN KEY ("payout_id") REFERENCES "public"."payouts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payout_unwinds" ADD CONSTRAINT "payout_unwinds_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payout_unwinds" ADD CONSTRAINT "payout_unwinds_income_id_income_id_fk" FOREIGN KEY ("income_id") REFERENCES "public"."income"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_proposed_by_users_id_fk" FOREIGN KEY ("proposed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_declined_by_users_id_fk" FOREIGN KEY ("declined_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_reversals" ADD CONSTRAINT "transfer_reversals_unwind_id_payout_unwinds_id_fk" FOREIGN KEY ("unwind_id") REFERENCES "public"."payout_unwinds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_reversals" ADD CONSTRAINT "transfer_reversals_payout_id_payouts_id_fk" FOREIGN KEY ("payout_id") REFERENCES "public"."payouts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_reversals" ADD CONSTRAINT "transfer_reversals_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_reversals" ADD CONSTRAINT "transfer_reversals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_reversals" ADD CONSTRAINT "transfer_reversals_transfer_id_transfers_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "public"."transfers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_payout_id_payouts_id_fk" FOREIGN KEY ("payout_id") REFERENCES "public"."payouts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_membership_id_project_members_id_fk" FOREIGN KEY ("membership_id") REFERENCES "public"."project_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payout_unwinds_project_idx" ON "payout_unwinds" USING btree ("project_id","created_at","id");--> statement-breakpoint
CREATE INDEX "payout_unwinds_payout_idx" ON "payout_unwinds" USING btree ("payout_id");--> statement-breakpoint
CREATE INDEX "payout_unwinds_income_idx" ON "payout_unwinds" USING btree ("income_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payouts_project_number_key" ON "payouts" USING btree ("project_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "payouts_open_key" ON "payouts" USING btree ("project_id","currency") WHERE "payouts"."status" = 'proposed';--> statement-breakpoint
CREATE INDEX "payouts_status_idx" ON "payouts" USING btree ("status","created_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "transfer_reversals_unwind_user_key" ON "transfer_reversals" USING btree ("unwind_id","user_id");--> statement-breakpoint
CREATE INDEX "transfer_reversals_project_idx" ON "transfer_reversals" USING btree ("project_id","created_at","id");--> statement-breakpoint
CREATE INDEX "transfer_reversals_status_idx" ON "transfer_reversals" USING btree ("status","created_at","id");--> statement-breakpoint
CREATE INDEX "transfer_reversals_payout_idx" ON "transfer_reversals" USING btree ("payout_id");--> statement-breakpoint
CREATE INDEX "transfer_reversals_transfer_idx" ON "transfer_reversals" USING btree ("transfer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "transfers_payout_membership_key" ON "transfers" USING btree ("payout_id","membership_id");--> statement-breakpoint
CREATE UNIQUE INDEX "transfers_stripe_transfer_id_key" ON "transfers" USING btree ("stripe_transfer_id");--> statement-breakpoint
CREATE INDEX "transfers_user_idx" ON "transfers" USING btree ("user_id","created_at","id");--> statement-breakpoint
CREATE INDEX "transfers_status_idx" ON "transfers" USING btree ("status","created_at","id");--> statement-breakpoint
CREATE INDEX "transfers_project_idx" ON "transfers" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "transfers_membership_idx" ON "transfers" USING btree ("membership_id");--> statement-breakpoint
ALTER TABLE "notification_prefs" ADD CONSTRAINT "notification_prefs_type_check" CHECK ("notification_prefs"."type" in ('invitation_received', 'invitation_suggested', 'mentioned', 'task_assigned', 'terms_waiting', 'application_received', 'application_declined', 'application_accepted', 'release_day', 'submission_approved', 'changes_requested', 'reconciliation_mismatch', 'payout_account_needed', 'campaign_ended', 'cancel_requested', 'project_cancelled', 'ship_by_warning', 'contribution_requested', 'contribution_reminder', 'cost_release_held', 'cost_receipt_overdue', 'payout_proposed', 'payout_held'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_type_check" CHECK ("notifications"."type" in ('invitation_received', 'invitation_suggested', 'mentioned', 'task_assigned', 'terms_waiting', 'application_received', 'application_declined', 'application_accepted', 'release_day', 'submission_approved', 'changes_requested', 'reconciliation_mismatch', 'payout_account_needed', 'campaign_ended', 'cancel_requested', 'project_cancelled', 'ship_by_warning', 'contribution_requested', 'contribution_reminder', 'cost_release_held', 'cost_receipt_overdue', 'payout_proposed', 'payout_held'));