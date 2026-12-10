ALTER TABLE "notification_prefs" DROP CONSTRAINT "notification_prefs_type_check";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_type_check";--> statement-breakpoint
ALTER TABLE "campaigns" DROP CONSTRAINT "campaigns_status_check";--> statement-breakpoint
ALTER TABLE "pledges" DROP CONSTRAINT "pledges_status_check";--> statement-breakpoint
ALTER TABLE "pledges" DROP CONSTRAINT "pledges_saved_check";--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "collect_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "ended_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "ended_by" uuid;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "settled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pledges" ADD COLUMN "payment_intent_id" text;--> statement-breakpoint
ALTER TABLE "pledges" ADD COLUMN "paid_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pledges" ADD COLUMN "charge_failure" text;--> statement-breakpoint
ALTER TABLE "pledges" ADD COLUMN "pay_checkout_session_id" text;--> statement-breakpoint
ALTER TABLE "pledges" ADD COLUMN "pay_checkout_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pledges" ADD COLUMN "pay_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "pledges" ADD COLUMN "refund_id" text;--> statement-breakpoint
ALTER TABLE "pledges" ADD COLUMN "refunded_cents" bigint;--> statement-breakpoint
ALTER TABLE "pledges" ADD COLUMN "ended_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_ended_by_users_id_fk" FOREIGN KEY ("ended_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "pledges_payment_intent_id_key" ON "pledges" USING btree ("payment_intent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pledges_pay_checkout_session_id_key" ON "pledges" USING btree ("pay_checkout_session_id");--> statement-breakpoint
ALTER TABLE "notification_prefs" ADD CONSTRAINT "notification_prefs_type_check" CHECK ("notification_prefs"."type" in ('invitation_received', 'invitation_suggested', 'mentioned', 'task_assigned', 'terms_waiting', 'application_received', 'application_declined', 'application_accepted', 'release_day', 'submission_approved', 'changes_requested', 'reconciliation_mismatch', 'payout_account_needed', 'campaign_ended'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_type_check" CHECK ("notifications"."type" in ('invitation_received', 'invitation_suggested', 'mentioned', 'task_assigned', 'terms_waiting', 'application_received', 'application_declined', 'application_accepted', 'release_day', 'submission_approved', 'changes_requested', 'reconciliation_mismatch', 'payout_account_needed', 'campaign_ended'));--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_collect_check" CHECK (("campaigns"."status" in ('collecting', 'funded') and "campaigns"."collect_until" is not null)
        or ("campaigns"."status" in ('draft', 'live') and "campaigns"."collect_until" is null)
        or "campaigns"."status" in ('failed', 'cancelled'));--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_ended_check" CHECK (("campaigns"."status" in ('funded', 'failed', 'cancelled')) = ("campaigns"."ended_at" is not null)
        and ("campaigns"."status" = 'cancelled') = ("campaigns"."ended_by" is not null));--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_settled_check" CHECK ("campaigns"."settled_at" is null or ("campaigns"."collect_until" is not null
        and "campaigns"."status" in ('funded', 'failed')));--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_status_check" CHECK ("campaigns"."status" in ('draft', 'live', 'collecting', 'funded', 'failed', 'cancelled'));--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_payment_intent_check" CHECK ("pledges"."payment_intent_id" ~ '^pi_[A-Za-z0-9_]+$');--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_charge_failure_check" CHECK ("pledges"."charge_failure" ~ '^[a-z_]{1,64}$');--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_pay_checkout_check" CHECK ("pledges"."pay_checkout_session_id" ~ '^cs_[A-Za-z0-9_]+$'
        and ("pledges"."pay_checkout_session_id" is null) = ("pledges"."pay_checkout_expires_at" is null));--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_pay_attempts_check" CHECK ("pledges"."pay_attempts" >= 0);--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_refund_id_check" CHECK ("pledges"."refund_id" ~ '^re_[A-Za-z0-9_]+$');--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_charged_check" CHECK (("pledges"."status" in ('charging', 'paid', 'payment_failed', 'dropped', 'refunded'))
          = ("pledges"."payment_intent_id" is not null)
        and ("pledges"."status" in ('paid', 'refunded')) = ("pledges"."paid_at" is not null)
        and ("pledges"."status" not in ('payment_failed', 'dropped') or "pledges"."charge_failure" is not null));--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_refunded_check" CHECK (("pledges"."status" = 'refunded') = ("pledges"."refunded_cents" is not null)
        and ("pledges"."refunded_cents" is null or "pledges"."refunded_cents" >= 0)
        and ("pledges"."refund_id" is null or "pledges"."status" = 'refunded'));--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_ended_check" CHECK (("pledges"."status" in ('released', 'dropped', 'refunded')) = ("pledges"."ended_at" is not null));--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_status_check" CHECK ("pledges"."status" in ('pending', 'active', 'expired', 'cancelled', 'released', 'charging',
        'paid', 'payment_failed', 'dropped', 'refunded'));--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_saved_check" CHECK ("pledges"."status" in ('pending', 'expired')
        or ("pledges"."setup_intent_id" is not null and "pledges"."payment_method_id" is not null
          and ("pledges"."status" = 'released' or ("pledges"."link_token_hash" is not null
            and "pledges"."activated_at" is not null))));