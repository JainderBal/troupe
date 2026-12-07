CREATE TABLE "task_notes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"author_id" uuid NOT NULL,
	"body" text NOT NULL,
	"via" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "task_notes_via_check" CHECK ("task_notes"."via" in ('web', 'claude_code')),
	CONSTRAINT "task_notes_body_check" CHECK ("task_notes"."body" <> '')
);
--> statement-breakpoint
CREATE TABLE "task_proposals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"kind" text NOT NULL,
	"suggested_assignee_id" uuid,
	"due_date" date,
	"source_message_ids" uuid[] NOT NULL,
	"status" text NOT NULL,
	"proposed_by" uuid NOT NULL,
	"via" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"task_id" uuid,
	"reject_reason" text,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "task_proposals_kind_check" CHECK ("task_proposals"."kind" in ('work', 'ops')),
	CONSTRAINT "task_proposals_via_check" CHECK ("task_proposals"."via" in ('web', 'claude_code')),
	CONSTRAINT "task_proposals_status_check" CHECK (("task_proposals"."status" = 'pending' and "task_proposals"."decided_by" is null and "task_proposals"."decided_at" is null and "task_proposals"."task_id" is null and "task_proposals"."reject_reason" is null)
        or ("task_proposals"."status" = 'accepted' and "task_proposals"."decided_by" is not null and "task_proposals"."decided_at" is not null and "task_proposals"."reject_reason" is null)
        or ("task_proposals"."status" = 'rejected' and "task_proposals"."decided_by" is not null and "task_proposals"."decided_at" is not null and "task_proposals"."task_id" is null)),
	CONSTRAINT "task_proposals_title_check" CHECK ("task_proposals"."title" <> ''),
	CONSTRAINT "task_proposals_sources_check" CHECK (cardinality("task_proposals"."source_message_ids") <= 20),
	CONSTRAINT "task_proposals_version_check" CHECK ("task_proposals"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "task_notes" ADD CONSTRAINT "task_notes_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_notes" ADD CONSTRAINT "task_notes_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_notes" ADD CONSTRAINT "task_notes_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_proposals" ADD CONSTRAINT "task_proposals_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_proposals" ADD CONSTRAINT "task_proposals_suggested_assignee_id_users_id_fk" FOREIGN KEY ("suggested_assignee_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_proposals" ADD CONSTRAINT "task_proposals_proposed_by_users_id_fk" FOREIGN KEY ("proposed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_proposals" ADD CONSTRAINT "task_proposals_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_proposals" ADD CONSTRAINT "task_proposals_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "task_notes_task_idx" ON "task_notes" USING btree ("task_id","created_at","id");--> statement-breakpoint
CREATE INDEX "task_notes_project_idx" ON "task_notes" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "task_proposals_project_idx" ON "task_proposals" USING btree ("project_id","status","created_at","id");--> statement-breakpoint
CREATE INDEX "task_proposals_task_idx" ON "task_proposals" USING btree ("task_id");