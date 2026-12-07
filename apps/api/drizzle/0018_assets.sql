CREATE TABLE "assets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"title" text NOT NULL,
	"file_name" text,
	"media_type" text,
	"size" bigint,
	"storage_key" text,
	"url" text,
	"added_by" uuid NOT NULL,
	"via" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone,
	"added_at" timestamp with time zone,
	CONSTRAINT "assets_scope_key" UNIQUE("project_id","id"),
	CONSTRAINT "assets_storage_key" UNIQUE("storage_key"),
	CONSTRAINT "assets_kind_check" CHECK ("assets"."kind" in ('file', 'link')),
	CONSTRAINT "assets_via_check" CHECK ("assets"."via" in ('web', 'claude_code')),
	CONSTRAINT "assets_shape_check" CHECK (case when "assets"."kind" = 'file' then "assets"."file_name" is not null and "assets"."media_type" is not null and "assets"."size" > 0 and "assets"."storage_key" is not null and "assets"."url" is null else "assets"."file_name" is null and "assets"."media_type" is null and "assets"."size" is null and "assets"."storage_key" is null and "assets"."url" is not null and "assets"."status" = 'ready' end),
	CONSTRAINT "assets_status_check" CHECK (("assets"."status" = 'pending' and "assets"."expires_at" is not null and "assets"."added_at" is null) or ("assets"."status" = 'ready' and "assets"."expires_at" is null and "assets"."added_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "discarded_objects" (
	"key" text PRIMARY KEY NOT NULL,
	"discarded_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "task_attachments" (
	"task_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"attached_by" uuid NOT NULL,
	"attached_at" timestamp with time zone NOT NULL,
	CONSTRAINT "task_attachments_task_id_asset_id_pk" PRIMARY KEY("task_id","asset_id")
);
--> statement-breakpoint
ALTER TABLE "messages" DROP CONSTRAINT "messages_deleted_check";--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "asset_ids" uuid[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_attachments" ADD CONSTRAINT "task_attachments_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_attachments" ADD CONSTRAINT "task_attachments_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_attachments" ADD CONSTRAINT "task_attachments_attached_by_users_id_fk" FOREIGN KEY ("attached_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assets_added_idx" ON "assets" USING btree ("project_id","added_at","id") WHERE "assets"."status" = 'ready';--> statement-breakpoint
CREATE INDEX "assets_expires_at_idx" ON "assets" USING btree ("expires_at") WHERE "assets"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "discarded_objects_discarded_at_idx" ON "discarded_objects" USING btree ("discarded_at");--> statement-breakpoint
CREATE INDEX "task_attachments_asset_id_idx" ON "task_attachments" USING btree ("asset_id");--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_deleted_check" CHECK (("messages"."deleted_at" is null) = ("messages"."deleted_by" is null) and ("messages"."deleted_at" is not null or "messages"."body" <> '' or cardinality("messages"."asset_ids") > 0) and ("messages"."deleted_at" is null or ("messages"."body" = '' and cardinality("messages"."mentions") = 0 and cardinality("messages"."asset_ids") = 0)));--> statement-breakpoint
-- Written by hand: a file's stored object never outlives its row (#24). Whichever way the row
-- goes (deleted, expired unfinished, or with its project or task), its key waits here for the
-- cleanup job to delete the object.
CREATE FUNCTION "discard_asset_object"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "discarded_objects" ("key", "discarded_at") VALUES (OLD."storage_key", now())
    ON CONFLICT ("key") DO NOTHING;
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE TRIGGER "assets_discard_object" AFTER DELETE ON "assets" FOR EACH ROW
  WHEN (OLD."storage_key" IS NOT NULL) EXECUTE FUNCTION "discard_asset_object"();
