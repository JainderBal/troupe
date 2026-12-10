CREATE TABLE "agent_review_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"submission_id" uuid NOT NULL,
	"requested_by" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_reviews" (
	"id" uuid PRIMARY KEY NOT NULL,
	"submission_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"reviewer_id" uuid NOT NULL,
	"verdict" text NOT NULL,
	"findings" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "agent_reviews_verdict_check" CHECK ("agent_reviews"."verdict" in ('pass', 'fail')),
	CONSTRAINT "agent_reviews_revision_check" CHECK ("agent_reviews"."revision" >= 1),
	CONSTRAINT "agent_reviews_findings_check" CHECK (case when jsonb_typeof("agent_reviews"."findings") = 'array' then jsonb_array_length("agent_reviews"."findings") <= 20 and ("agent_reviews"."verdict" = 'pass' or jsonb_array_length("agent_reviews"."findings") >= 1) else false end)
);
--> statement-breakpoint
CREATE TABLE "submission_escalations" (
	"submission_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"escalated_by" uuid NOT NULL,
	"codes" text[] NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "submission_escalations_pkey" PRIMARY KEY("submission_id","revision"),
	CONSTRAINT "submission_escalations_codes_check" CHECK (cardinality("submission_escalations"."codes") between 1 and 20)
);
--> statement-breakpoint
ALTER TABLE "agent_review_requests" ADD CONSTRAINT "agent_review_requests_submission_id_submissions_id_fk" FOREIGN KEY ("submission_id") REFERENCES "public"."submissions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_review_requests" ADD CONSTRAINT "agent_review_requests_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_reviews" ADD CONSTRAINT "agent_reviews_reviewer_id_users_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_reviews" ADD CONSTRAINT "agent_reviews_revision_fk" FOREIGN KEY ("submission_id","revision") REFERENCES "public"."submission_revisions"("submission_id","number") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submission_escalations" ADD CONSTRAINT "submission_escalations_escalated_by_users_id_fk" FOREIGN KEY ("escalated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submission_escalations" ADD CONSTRAINT "submission_escalations_revision_fk" FOREIGN KEY ("submission_id","revision") REFERENCES "public"."submission_revisions"("submission_id","number") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_review_requests_submission_idx" ON "agent_review_requests" USING btree ("submission_id");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_reviews_reviewer_idx" ON "agent_reviews" USING btree ("submission_id","revision","reviewer_id");