CREATE TABLE "briefs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"day" date NOT NULL,
	"since" timestamp with time zone NOT NULL,
	"facts" jsonb NOT NULL,
	"summary" text NOT NULL,
	"writer" text NOT NULL,
	"model" text,
	"message_id" uuid,
	"requested_by" uuid,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "briefs_kind_check" CHECK ("briefs"."kind" in ('daily', 'on_demand')),
	CONSTRAINT "briefs_requested_check" CHECK (("briefs"."kind" = 'daily') = ("briefs"."requested_by" is null)),
	CONSTRAINT "briefs_writer_check" CHECK (("briefs"."writer" = 'template' and "briefs"."model" is null)
        or ("briefs"."writer" = 'claude' and "briefs"."model" is not null and "briefs"."model" <> '')),
	CONSTRAINT "briefs_summary_check" CHECK ("briefs"."summary" <> ''),
	CONSTRAINT "briefs_since_check" CHECK ("briefs"."since" <= "briefs"."created_at")
);
--> statement-breakpoint
ALTER TABLE "briefs" ADD CONSTRAINT "briefs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "briefs" ADD CONSTRAINT "briefs_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "briefs_daily_idx" ON "briefs" USING btree ("project_id","day") WHERE "briefs"."kind" = 'daily';--> statement-breakpoint
CREATE INDEX "briefs_project_idx" ON "briefs" USING btree ("project_id","created_at","id");