CREATE TABLE "cost_contributions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"cost_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"amount_cents" integer NOT NULL,
	"currency" text NOT NULL,
	"status" text NOT NULL,
	"checkout_session_id" text,
	"checkout_expires_at" timestamp with time zone,
	"pay_attempts" integer NOT NULL,
	"payment_intent_id" text,
	"charge_id" text,
	"fee_cents" integer,
	"paid_at" timestamp with time zone,
	"reminded_on" date,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "cost_contributions_status_check" CHECK ("cost_contributions"."status" in ('requested', 'paid', 'refunded', 'cancelled')),
	CONSTRAINT "cost_contributions_amount_check" CHECK ("cost_contributions"."amount_cents" > 0),
	CONSTRAINT "cost_contributions_currency_check" CHECK ("cost_contributions"."currency" in ('usd', 'cad', 'eur', 'gbp', 'aud')),
	CONSTRAINT "cost_contributions_attempts_check" CHECK ("cost_contributions"."pay_attempts" >= 0),
	CONSTRAINT "cost_contributions_checkout_check" CHECK (("cost_contributions"."checkout_session_id" is null) = ("cost_contributions"."checkout_expires_at" is null)),
	CONSTRAINT "cost_contributions_paid_check" CHECK (("cost_contributions"."status" in ('paid', 'refunded'))
          = ("cost_contributions"."payment_intent_id" is not null and "cost_contributions"."paid_at" is not null)),
	CONSTRAINT "cost_contributions_cancelled_check" CHECK (("cost_contributions"."status" = 'cancelled') = ("cost_contributions"."cancelled_at" is not null)),
	CONSTRAINT "cost_contributions_fee_check" CHECK (("cost_contributions"."fee_cents" is null) = ("cost_contributions"."charge_id" is null)
        and ("cost_contributions"."charge_id" is null or "cost_contributions"."payment_intent_id" is not null)
        and ("cost_contributions"."fee_cents" is null or "cost_contributions"."fee_cents" >= 0)),
	CONSTRAINT "cost_contributions_updated_at_check" CHECK ("cost_contributions"."updated_at" >= "cost_contributions"."created_at")
);
--> statement-breakpoint
ALTER TABLE "notification_prefs" DROP CONSTRAINT "notification_prefs_type_check";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_type_check";--> statement-breakpoint
ALTER TABLE "costs" DROP CONSTRAINT "costs_status_check";--> statement-breakpoint
ALTER TABLE "costs" ADD COLUMN "funded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cost_contributions" ADD CONSTRAINT "cost_contributions_cost_id_costs_id_fk" FOREIGN KEY ("cost_id") REFERENCES "public"."costs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cost_contributions" ADD CONSTRAINT "cost_contributions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cost_contributions" ADD CONSTRAINT "cost_contributions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "cost_contributions_cost_user_key" ON "cost_contributions" USING btree ("cost_id","user_id");--> statement-breakpoint
CREATE INDEX "cost_contributions_project_idx" ON "cost_contributions" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "cost_contributions_user_idx" ON "cost_contributions" USING btree ("user_id","created_at","id");--> statement-breakpoint
CREATE INDEX "cost_contributions_requested_idx" ON "cost_contributions" USING btree ("created_at") WHERE "cost_contributions"."status" = 'requested';--> statement-breakpoint
CREATE UNIQUE INDEX "cost_contributions_checkout_key" ON "cost_contributions" USING btree ("checkout_session_id");--> statement-breakpoint
CREATE UNIQUE INDEX "cost_contributions_payment_key" ON "cost_contributions" USING btree ("payment_intent_id");--> statement-breakpoint
ALTER TABLE "notification_prefs" ADD CONSTRAINT "notification_prefs_type_check" CHECK ("notification_prefs"."type" in ('invitation_received', 'invitation_suggested', 'mentioned', 'task_assigned', 'terms_waiting', 'application_received', 'application_declined', 'application_accepted', 'release_day', 'submission_approved', 'changes_requested', 'reconciliation_mismatch', 'payout_account_needed', 'campaign_ended', 'cancel_requested', 'project_cancelled', 'ship_by_warning', 'contribution_requested', 'contribution_reminder'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_type_check" CHECK ("notifications"."type" in ('invitation_received', 'invitation_suggested', 'mentioned', 'task_assigned', 'terms_waiting', 'application_received', 'application_declined', 'application_accepted', 'release_day', 'submission_approved', 'changes_requested', 'reconciliation_mismatch', 'payout_account_needed', 'campaign_ended', 'cancel_requested', 'project_cancelled', 'ship_by_warning', 'contribution_requested', 'contribution_reminder'));--> statement-breakpoint
ALTER TABLE "costs" ADD CONSTRAINT "costs_funded_check" CHECK (("costs"."status" <> 'funded' or "costs"."funded_at" is not null)
        and ("costs"."status" not in ('open', 'approved', 'funding', 'declined')
          or "costs"."funded_at" is null));--> statement-breakpoint
ALTER TABLE "costs" ADD CONSTRAINT "costs_status_check" CHECK ("costs"."status" in ('open', 'approved', 'funding', 'funded', 'declined', 'cancelled'));