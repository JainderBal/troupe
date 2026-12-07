CREATE TABLE "activities" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"type" text NOT NULL,
	"actor_id" uuid NOT NULL,
	"via" text NOT NULL,
	"object_kind" text,
	"object_id" uuid,
	"data" jsonb NOT NULL,
	"audience_kind" text NOT NULL,
	"audience_user_ids" uuid[],
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "activities_via_check" CHECK ("activities"."via" in ('web', 'claude_code', 'system')),
	CONSTRAINT "activities_object_check" CHECK (("activities"."object_kind" is null) = ("activities"."object_id" is null)),
	CONSTRAINT "activities_audience_check" CHECK (("activities"."audience_kind" in ('members', 'owners') and "activities"."audience_user_ids" is null) or ("activities"."audience_kind" = 'users' and coalesce(cardinality("activities"."audience_user_ids"), 0) > 0))
);
--> statement-breakpoint
-- Events recorded before channels existed all came from the web app.
ALTER TABLE "outbox_events" ADD COLUMN "via" text DEFAULT 'web' NOT NULL;--> statement-breakpoint
ALTER TABLE "outbox_events" ALTER COLUMN "via" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "activities" ADD CONSTRAINT "activities_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activities" ADD CONSTRAINT "activities_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "activities_feed_idx" ON "activities" USING btree ("project_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_via_check" CHECK ("outbox_events"."via" in ('web', 'claude_code', 'system'));