CREATE TABLE "review_policies" (
	"project_id" uuid PRIMARY KEY NOT NULL,
	"required_owner_approvals" integer NOT NULL,
	"allow_sole_owner_self_approval" boolean NOT NULL,
	"updated_by" uuid NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"version" integer NOT NULL,
	CONSTRAINT "review_policies_version_check" CHECK ("review_policies"."version" >= 2),
	CONSTRAINT "review_policies_approvals_check" CHECK ("review_policies"."required_owner_approvals" between 1 and 10)
);
--> statement-breakpoint
CREATE TABLE "submission_revisions" (
	"submission_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"note" text,
	"links" text[] NOT NULL,
	"asset_ids" uuid[] NOT NULL,
	"via" text NOT NULL,
	"submitted_at" timestamp with time zone NOT NULL,
	CONSTRAINT "submission_revisions_submission_id_number_pk" PRIMARY KEY("submission_id","number"),
	CONSTRAINT "submission_revisions_number_check" CHECK ("submission_revisions"."number" >= 1),
	CONSTRAINT "submission_revisions_note_check" CHECK ("submission_revisions"."note" is null or "submission_revisions"."note" <> ''),
	CONSTRAINT "submission_revisions_proof_check" CHECK (cardinality("submission_revisions"."links") <= 20 and cardinality("submission_revisions"."asset_ids") <= 20 and cardinality("submission_revisions"."links") + cardinality("submission_revisions"."asset_ids") >= 1),
	CONSTRAINT "submission_revisions_via_check" CHECK ("submission_revisions"."via" in ('web', 'claude_code'))
);
--> statement-breakpoint
CREATE TABLE "submissions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"deliverable_key" text,
	"submitted_by" uuid NOT NULL,
	"status" text NOT NULL,
	"current_revision" integer NOT NULL,
	"withdrawn_reason" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"version" integer NOT NULL,
	CONSTRAINT "submissions_status_check" CHECK ("submissions"."status" in ('open', 'changes_requested', 'approved', 'withdrawn')),
	CONSTRAINT "submissions_withdrawn_check" CHECK (("submissions"."status" = 'withdrawn') = ("submissions"."withdrawn_reason" is not null)),
	CONSTRAINT "submissions_withdrawn_reason_check" CHECK ("submissions"."withdrawn_reason" in ('withdrawn', 'reassigned', 'review_waived', 'submitter_left')),
	CONSTRAINT "submissions_revision_check" CHECK ("submissions"."current_revision" >= 1),
	CONSTRAINT "submissions_version_check" CHECK ("submissions"."version" >= 1),
	CONSTRAINT "submissions_deliverable_key_check" CHECK ("submissions"."deliverable_key" is null or "submissions"."deliverable_key" <> '')
);
--> statement-breakpoint
ALTER TABLE "review_policies" ADD CONSTRAINT "review_policies_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_policies" ADD CONSTRAINT "review_policies_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submission_revisions" ADD CONSTRAINT "submission_revisions_submission_id_submissions_id_fk" FOREIGN KEY ("submission_id") REFERENCES "public"."submissions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_submitted_by_users_id_fk" FOREIGN KEY ("submitted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "submissions_project_idx" ON "submissions" USING btree ("project_id","created_at","id");--> statement-breakpoint
CREATE INDEX "submissions_task_idx" ON "submissions" USING btree ("task_id");--> statement-breakpoint
CREATE UNIQUE INDEX "submissions_task_active_idx" ON "submissions" USING btree ("task_id") WHERE "submissions"."status" in ('open', 'changes_requested');