CREATE TABLE "submission_reviews" (
	"id" uuid PRIMARY KEY NOT NULL,
	"submission_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"reviewer_id" uuid NOT NULL,
	"decision" text NOT NULL,
	"comment" text,
	"self_approval" boolean NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "submission_reviews_decision_check" CHECK ("submission_reviews"."decision" in ('approve', 'request_changes')),
	CONSTRAINT "submission_reviews_revision_check" CHECK ("submission_reviews"."revision" >= 1),
	CONSTRAINT "submission_reviews_comment_check" CHECK (("submission_reviews"."comment" is null or "submission_reviews"."comment" <> '') and ("submission_reviews"."decision" = 'approve' or "submission_reviews"."comment" is not null)),
	CONSTRAINT "submission_reviews_self_approval_check" CHECK (not "submission_reviews"."self_approval" or "submission_reviews"."decision" = 'approve')
);
--> statement-breakpoint
ALTER TABLE "notification_prefs" DROP CONSTRAINT "notification_prefs_type_check";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_type_check";--> statement-breakpoint
ALTER TABLE "submission_reviews" ADD CONSTRAINT "submission_reviews_reviewer_id_users_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submission_reviews" ADD CONSTRAINT "submission_reviews_revision_fk" FOREIGN KEY ("submission_id","revision") REFERENCES "public"."submission_revisions"("submission_id","number") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "submission_reviews_revision_idx" ON "submission_reviews" USING btree ("submission_id","revision","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "submission_reviews_approval_idx" ON "submission_reviews" USING btree ("submission_id","revision","reviewer_id") WHERE "submission_reviews"."decision" = 'approve';--> statement-breakpoint
ALTER TABLE "notification_prefs" ADD CONSTRAINT "notification_prefs_type_check" CHECK ("notification_prefs"."type" in ('invitation_received', 'invitation_suggested', 'mentioned', 'task_assigned', 'terms_waiting', 'application_received', 'application_declined', 'application_accepted', 'release_day', 'submission_approved', 'changes_requested'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_type_check" CHECK ("notifications"."type" in ('invitation_received', 'invitation_suggested', 'mentioned', 'task_assigned', 'terms_waiting', 'application_received', 'application_declined', 'application_accepted', 'release_day', 'submission_approved', 'changes_requested'));