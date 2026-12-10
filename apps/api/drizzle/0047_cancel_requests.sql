CREATE TABLE "cancel_approvals" (
	"request_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"approved_at" timestamp with time zone NOT NULL,
	CONSTRAINT "cancel_approvals_pkey" PRIMARY KEY("request_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "cancel_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"requested_by" uuid NOT NULL,
	"reason" text NOT NULL,
	"status" text NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"lapse_reason" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "cancel_requests_status_check" CHECK ("cancel_requests"."status" in ('open', 'approved', 'declined', 'withdrawn', 'lapsed')),
	CONSTRAINT "cancel_requests_reason_check" CHECK (char_length("cancel_requests"."reason") between 1 and 2000),
	CONSTRAINT "cancel_requests_decided_check" CHECK (("cancel_requests"."status" = 'open') = ("cancel_requests"."decided_at" is null)
        and ("cancel_requests"."status" in ('open', 'lapsed')) = ("cancel_requests"."decided_by" is null)
        and ("cancel_requests"."status" <> 'withdrawn' or "cancel_requests"."decided_by" = "cancel_requests"."requested_by")),
	CONSTRAINT "cancel_requests_lapse_check" CHECK (("cancel_requests"."status" = 'lapsed') = ("cancel_requests"."lapse_reason" is not null)
        and ("cancel_requests"."lapse_reason" is null or "cancel_requests"."lapse_reason" in ('member_joined',
          'member_left', 'project_completed', 'project_cancelled'))),
	CONSTRAINT "cancel_requests_updated_at_check" CHECK ("cancel_requests"."updated_at" >= "cancel_requests"."created_at")
);
--> statement-breakpoint
CREATE TABLE "ship_by_warnings" (
	"project_id" uuid NOT NULL,
	"ship_by" date NOT NULL,
	"days" integer NOT NULL,
	"sent_on" date NOT NULL,
	"sent_at" timestamp with time zone NOT NULL,
	CONSTRAINT "ship_by_warnings_pkey" PRIMARY KEY("project_id","ship_by","days"),
	CONSTRAINT "ship_by_warnings_days_check" CHECK ("ship_by_warnings"."days" in (30, 7))
);
--> statement-breakpoint
ALTER TABLE "projects" DROP CONSTRAINT "projects_status_check";--> statement-breakpoint
ALTER TABLE "projects" DROP CONSTRAINT "projects_lifecycle_check";--> statement-breakpoint
ALTER TABLE "notification_prefs" DROP CONSTRAINT "notification_prefs_type_check";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_type_check";--> statement-breakpoint
ALTER TABLE "campaigns" DROP CONSTRAINT "campaigns_ended_check";--> statement-breakpoint
ALTER TABLE "campaigns" DROP CONSTRAINT "campaigns_settled_check";--> statement-breakpoint
ALTER TABLE "pledges" DROP CONSTRAINT "pledges_charged_check";--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "cancelled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cancel_approvals" ADD CONSTRAINT "cancel_approvals_request_id_cancel_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."cancel_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cancel_approvals" ADD CONSTRAINT "cancel_approvals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cancel_requests" ADD CONSTRAINT "cancel_requests_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cancel_requests" ADD CONSTRAINT "cancel_requests_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cancel_requests" ADD CONSTRAINT "cancel_requests_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ship_by_warnings" ADD CONSTRAINT "ship_by_warnings_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "cancel_requests_open_key" ON "cancel_requests" USING btree ("project_id") WHERE "cancel_requests"."status" = 'open';--> statement-breakpoint
CREATE INDEX "cancel_requests_project_idx" ON "cancel_requests" USING btree ("project_id","created_at","id");--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_status_check" CHECK ("projects"."status" in ('forming', 'active', 'done', 'cancelled'));--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_lifecycle_check" CHECK (("projects"."status" = 'forming' and "projects"."activated_at" is null and "projects"."completed_at" is null and "projects"."cancelled_at" is null)
        or ("projects"."status" = 'active' and "projects"."activated_at" is not null and "projects"."completed_at" is null and "projects"."cancelled_at" is null)
        or ("projects"."status" = 'done' and "projects"."activated_at" is not null and "projects"."completed_at" is not null and "projects"."cancelled_at" is null)
        or ("projects"."status" = 'cancelled' and "projects"."activated_at" is not null and "projects"."completed_at" is null and "projects"."cancelled_at" is not null));--> statement-breakpoint
ALTER TABLE "notification_prefs" ADD CONSTRAINT "notification_prefs_type_check" CHECK ("notification_prefs"."type" in ('invitation_received', 'invitation_suggested', 'mentioned', 'task_assigned', 'terms_waiting', 'application_received', 'application_declined', 'application_accepted', 'release_day', 'submission_approved', 'changes_requested', 'reconciliation_mismatch', 'payout_account_needed', 'campaign_ended', 'cancel_requested', 'project_cancelled', 'ship_by_warning'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_type_check" CHECK ("notifications"."type" in ('invitation_received', 'invitation_suggested', 'mentioned', 'task_assigned', 'terms_waiting', 'application_received', 'application_declined', 'application_accepted', 'release_day', 'submission_approved', 'changes_requested', 'reconciliation_mismatch', 'payout_account_needed', 'campaign_ended', 'cancel_requested', 'project_cancelled', 'ship_by_warning'));--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_ended_check" CHECK (("campaigns"."status" in ('funded', 'failed', 'cancelled')) = ("campaigns"."ended_at" is not null)
        and ("campaigns"."ended_by" is null or "campaigns"."status" = 'cancelled')
        and ("campaigns"."status" <> 'cancelled' or "campaigns"."ended_by" is not null
          or "campaigns"."collect_until" is not null));--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_settled_check" CHECK ("campaigns"."settled_at" is null or ("campaigns"."collect_until" is not null
        and "campaigns"."status" in ('funded', 'failed', 'cancelled')));--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_charged_check" CHECK (("pledges"."status" not in ('charging', 'paid', 'payment_failed', 'dropped', 'refunded')
          or "pledges"."payment_intent_id" is not null)
        and ("pledges"."payment_intent_id" is null or "pledges"."status" in ('charging', 'paid',
          'payment_failed', 'dropped', 'refunded', 'released'))
        and ("pledges"."status" in ('paid', 'refunded')) = ("pledges"."paid_at" is not null)
        and ("pledges"."status" not in ('payment_failed', 'dropped') or "pledges"."charge_failure" is not null));