CREATE TABLE "agent_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	"tool_call_count" integer NOT NULL,
	"last_tool" text NOT NULL,
	CONSTRAINT "agent_sessions_count_check" CHECK ("agent_sessions"."tool_call_count" >= 1),
	CONSTRAINT "agent_sessions_tool_check" CHECK ("agent_sessions"."last_tool" ~ '^[a-z][a-z0-9]*(_[a-z0-9]+)*$'),
	CONSTRAINT "agent_sessions_seen_check" CHECK ("agent_sessions"."last_seen_at" >= "agent_sessions"."started_at"),
	CONSTRAINT "agent_sessions_finished_check" CHECK ("agent_sessions"."finished_at" is null or "agent_sessions"."finished_at" = "agent_sessions"."last_seen_at")
);
--> statement-breakpoint
ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_sessions_project_idx" ON "agent_sessions" USING btree ("project_id","last_seen_at","id");--> statement-breakpoint
CREATE INDEX "agent_sessions_task_idx" ON "agent_sessions" USING btree ("task_id");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_sessions_open_key" ON "agent_sessions" USING btree ("user_id","task_id") WHERE "agent_sessions"."finished_at" is null;