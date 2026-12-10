CREATE TABLE "cost_changes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"cost_id" uuid NOT NULL,
	"from_status" text,
	"to_status" text NOT NULL,
	"version" integer NOT NULL,
	"actor_id" uuid,
	"via" text,
	"rule" text,
	"details" jsonb NOT NULL,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "cost_changes_status_check" CHECK ("cost_changes"."to_status" in ('open', 'approved', 'funding', 'funded', 'released', 'completed',
          'declined', 'cancelled', 'refunding', 'refunded')
        and ("cost_changes"."from_status" is null or "cost_changes"."from_status" in ('open', 'approved', 'funding',
          'funded', 'released', 'completed', 'declined', 'cancelled', 'refunding', 'refunded'))),
	CONSTRAINT "cost_changes_version_check" CHECK ("cost_changes"."version" >= 1),
	CONSTRAINT "cost_changes_by_check" CHECK (("cost_changes"."actor_id" is null) = ("cost_changes"."via" is null)
        and ("cost_changes"."actor_id" is null) = ("cost_changes"."rule" is not null)
        and ("cost_changes"."via" is null or "cost_changes"."via" in ('web', 'claude_code'))),
	CONSTRAINT "cost_changes_rule_check" CHECK ("cost_changes"."rule" is null or "cost_changes"."rule" in ('shares_asked', 'nothing_owed', 'all_paid',
        'release_held', 'released', 'receipt_overdue', 'refunds_started', 'all_refunded',
        'member_joined', 'member_left', 'project_completed', 'project_cancelled',
        'deadline_passed', 'buyer_not_ready'))
);
--> statement-breakpoint
ALTER TABLE "notification_prefs" DROP CONSTRAINT "notification_prefs_type_check";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_type_check";--> statement-breakpoint
ALTER TABLE "costs" DROP CONSTRAINT "costs_status_check";--> statement-breakpoint
ALTER TABLE "costs" DROP CONSTRAINT "costs_reason_check";--> statement-breakpoint
ALTER TABLE "costs" DROP CONSTRAINT "costs_lapse_check";--> statement-breakpoint
ALTER TABLE "costs" DROP CONSTRAINT "costs_funded_check";--> statement-breakpoint
ALTER TABLE "cost_contributions" ADD COLUMN "transfer_id" text;--> statement-breakpoint
ALTER TABLE "cost_contributions" ADD COLUMN "released_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cost_contributions" ADD COLUMN "refund_id" text;--> statement-breakpoint
ALTER TABLE "cost_contributions" ADD COLUMN "refunded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "costs" ADD COLUMN "release_held_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "costs" ADD COLUMN "released_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "costs" ADD COLUMN "receipt_asset_id" uuid;--> statement-breakpoint
ALTER TABLE "costs" ADD COLUMN "spent_cents" integer;--> statement-breakpoint
ALTER TABLE "costs" ADD COLUMN "receipt_note" text;--> statement-breakpoint
ALTER TABLE "costs" ADD COLUMN "completed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "costs" ADD COLUMN "receipt_reminded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "costs" ADD COLUMN "refunded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cost_changes" ADD CONSTRAINT "cost_changes_cost_id_costs_id_fk" FOREIGN KEY ("cost_id") REFERENCES "public"."costs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cost_changes" ADD CONSTRAINT "cost_changes_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cost_changes_cost_idx" ON "cost_changes" USING btree ("cost_id","at","id");--> statement-breakpoint
ALTER TABLE "costs" ADD CONSTRAINT "costs_receipt_asset_id_assets_id_fk" FOREIGN KEY ("receipt_asset_id") REFERENCES "public"."assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cost_contributions_unreleased_idx" ON "cost_contributions" USING btree ("created_at") WHERE "cost_contributions"."status" = 'paid' and "cost_contributions"."released_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "cost_contributions_transfer_key" ON "cost_contributions" USING btree ("transfer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "cost_contributions_refund_key" ON "cost_contributions" USING btree ("refund_id");--> statement-breakpoint
CREATE INDEX "costs_status_idx" ON "costs" USING btree ("status","created_at","id");--> statement-breakpoint
CREATE INDEX "costs_receipt_asset_idx" ON "costs" USING btree ("receipt_asset_id");--> statement-breakpoint
ALTER TABLE "notification_prefs" ADD CONSTRAINT "notification_prefs_type_check" CHECK ("notification_prefs"."type" in ('invitation_received', 'invitation_suggested', 'mentioned', 'task_assigned', 'terms_waiting', 'application_received', 'application_declined', 'application_accepted', 'release_day', 'submission_approved', 'changes_requested', 'reconciliation_mismatch', 'payout_account_needed', 'campaign_ended', 'cancel_requested', 'project_cancelled', 'ship_by_warning', 'contribution_requested', 'contribution_reminder', 'cost_release_held', 'cost_receipt_overdue'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_type_check" CHECK ("notifications"."type" in ('invitation_received', 'invitation_suggested', 'mentioned', 'task_assigned', 'terms_waiting', 'application_received', 'application_declined', 'application_accepted', 'release_day', 'submission_approved', 'changes_requested', 'reconciliation_mismatch', 'payout_account_needed', 'campaign_ended', 'cancel_requested', 'project_cancelled', 'ship_by_warning', 'contribution_requested', 'contribution_reminder', 'cost_release_held', 'cost_receipt_overdue'));--> statement-breakpoint
ALTER TABLE "cost_contributions" ADD CONSTRAINT "cost_contributions_release_check" CHECK (("cost_contributions"."released_at" is null
          or ("cost_contributions"."status" = 'paid' and "cost_contributions"."charge_id" is not null))
        and ("cost_contributions"."transfer_id" is null or "cost_contributions"."released_at" is not null));--> statement-breakpoint
ALTER TABLE "cost_contributions" ADD CONSTRAINT "cost_contributions_refund_check" CHECK (("cost_contributions"."status" = 'refunded') = ("cost_contributions"."refunded_at" is not null)
        and ("cost_contributions"."refund_id" is null or "cost_contributions"."refunded_at" is not null));--> statement-breakpoint
ALTER TABLE "costs" ADD CONSTRAINT "costs_release_check" CHECK (("costs"."status" in ('released', 'completed')) = ("costs"."released_at" is not null)
        and ("costs"."release_held_at" is null or "costs"."funded_at" is not null)
        and ("costs"."receipt_reminded_at" is null or "costs"."released_at" is not null));--> statement-breakpoint
ALTER TABLE "costs" ADD CONSTRAINT "costs_receipt_check" CHECK (("costs"."status" = 'completed') = ("costs"."completed_at" is not null)
        and ("costs"."completed_at" is null) = ("costs"."spent_cents" is null)
        and ("costs"."spent_cents" is null or "costs"."spent_cents" >= 0)
        and ("costs"."receipt_asset_id" is null or "costs"."completed_at" is not null)
        and ("costs"."receipt_note" is null or ("costs"."completed_at" is not null
          and char_length("costs"."receipt_note") between 1 and 1000)));--> statement-breakpoint
ALTER TABLE "costs" ADD CONSTRAINT "costs_refunded_check" CHECK (("costs"."status" = 'refunded') = ("costs"."refunded_at" is not null));--> statement-breakpoint
ALTER TABLE "costs" ADD CONSTRAINT "costs_status_check" CHECK ("costs"."status" in ('open', 'approved', 'funding', 'funded', 'released', 'completed',
        'declined', 'cancelled', 'refunding', 'refunded'));--> statement-breakpoint
ALTER TABLE "costs" ADD CONSTRAINT "costs_reason_check" CHECK (("costs"."status" in ('declined', 'cancelled', 'refunding', 'refunded')
          and "costs"."lapse_reason" is null) = ("costs"."reason" is not null)
        and ("costs"."reason" is null or char_length("costs"."reason") between 1 and 1000));--> statement-breakpoint
ALTER TABLE "costs" ADD CONSTRAINT "costs_lapse_check" CHECK ("costs"."lapse_reason" is null or ("costs"."status" in ('cancelled', 'refunding', 'refunded')
        and "costs"."lapse_reason" in ('member_joined', 'member_left', 'project_completed',
          'project_cancelled', 'deadline_passed', 'buyer_not_ready')));--> statement-breakpoint
ALTER TABLE "costs" ADD CONSTRAINT "costs_funded_check" CHECK (("costs"."status" not in ('funded', 'released', 'completed') or "costs"."funded_at" is not null)
        and ("costs"."status" not in ('open', 'approved', 'funding', 'declined')
          or "costs"."funded_at" is null));