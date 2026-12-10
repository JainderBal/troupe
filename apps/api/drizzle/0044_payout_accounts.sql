CREATE TABLE "payout_accounts" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"stripe_account_id" text NOT NULL,
	"country" text NOT NULL,
	"status" text NOT NULL,
	"transfers_active" boolean NOT NULL,
	"payouts_enabled" boolean NOT NULL,
	"details_submitted" boolean NOT NULL,
	"requirements_due" text[] NOT NULL,
	"disabled_reason" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "payout_accounts_stripe_account_id_check" CHECK ("payout_accounts"."stripe_account_id" ~ '^acct_[A-Za-z0-9]+$'),
	CONSTRAINT "payout_accounts_country_check" CHECK ("payout_accounts"."country" ~ '^[A-Z]{2}$'),
	CONSTRAINT "payout_accounts_status_check" CHECK ("payout_accounts"."status" in ('onboarding', 'restricted', 'enabled', 'disabled')),
	CONSTRAINT "payout_accounts_enabled_check" CHECK ("payout_accounts"."status" <> 'enabled' or "payout_accounts"."transfers_active"),
	CONSTRAINT "payout_accounts_updated_at_check" CHECK ("payout_accounts"."updated_at" >= "payout_accounts"."created_at")
);
--> statement-breakpoint
ALTER TABLE "notification_prefs" DROP CONSTRAINT "notification_prefs_type_check";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_type_check";--> statement-breakpoint
ALTER TABLE "payout_accounts" ADD CONSTRAINT "payout_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payout_accounts_stripe_account_id_key" ON "payout_accounts" USING btree ("stripe_account_id");--> statement-breakpoint
ALTER TABLE "notification_prefs" ADD CONSTRAINT "notification_prefs_type_check" CHECK ("notification_prefs"."type" in ('invitation_received', 'invitation_suggested', 'mentioned', 'task_assigned', 'terms_waiting', 'application_received', 'application_declined', 'application_accepted', 'release_day', 'submission_approved', 'changes_requested', 'reconciliation_mismatch', 'payout_account_needed'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_type_check" CHECK ("notifications"."type" in ('invitation_received', 'invitation_suggested', 'mentioned', 'task_assigned', 'terms_waiting', 'application_received', 'application_declined', 'application_accepted', 'release_day', 'submission_approved', 'changes_requested', 'reconciliation_mismatch', 'payout_account_needed'));