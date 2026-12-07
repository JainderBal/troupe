CREATE TABLE "channels" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"task_id" uuid,
	"owner_id" uuid,
	"created_at" timestamp with time zone NOT NULL,
	"last_message_at" timestamp with time zone,
	CONSTRAINT "channels_kind_check" CHECK ("channels"."kind" in ('project', 'task', 'lane')),
	CONSTRAINT "channels_task_check" CHECK (("channels"."kind" = 'task') = ("channels"."task_id" is not null)),
	CONSTRAINT "channels_lane_check" CHECK (("channels"."kind" = 'lane') = ("channels"."owner_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "messages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"author_id" uuid,
	"body" text NOT NULL,
	"mentions" uuid[] NOT NULL,
	"via" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"edited_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"deleted_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "messages_via_check" CHECK ("messages"."via" in ('web', 'claude_code', 'system')),
	CONSTRAINT "messages_author_check" CHECK (("messages"."author_id" is null) = ("messages"."via" = 'system')),
	CONSTRAINT "messages_deleted_check" CHECK (("messages"."deleted_at" is null) = ("messages"."deleted_by" is null) and ("messages"."deleted_at" is null) = ("messages"."body" <> '') and ("messages"."deleted_at" is null or cardinality("messages"."mentions") = 0)),
	CONSTRAINT "messages_version_check" CHECK ("messages"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "channels" ADD CONSTRAINT "channels_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channels" ADD CONSTRAINT "channels_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channels" ADD CONSTRAINT "channels_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "channels_project_key" ON "channels" USING btree ("project_id") WHERE "channels"."kind" = 'project';--> statement-breakpoint
CREATE UNIQUE INDEX "channels_lane_key" ON "channels" USING btree ("project_id","owner_id") WHERE "channels"."kind" = 'lane';--> statement-breakpoint
CREATE UNIQUE INDEX "channels_task_key" ON "channels" USING btree ("task_id") WHERE "channels"."kind" = 'task';--> statement-breakpoint
CREATE INDEX "channels_threads_idx" ON "channels" USING btree ("project_id","last_message_at","id") WHERE "channels"."kind" = 'task' and "channels"."last_message_at" is not null;--> statement-breakpoint
CREATE INDEX "messages_channel_idx" ON "messages" USING btree ("channel_id","created_at","id");