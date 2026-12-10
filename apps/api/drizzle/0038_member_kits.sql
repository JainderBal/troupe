CREATE TABLE "kit_templates" (
	"project_id" uuid PRIMARY KEY NOT NULL,
	"auto_dm_keyword" text,
	"dm_text" text NOT NULL,
	"pitch_caption" text NOT NULL,
	"release_caption" text NOT NULL,
	"updated_by" uuid NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"version" integer NOT NULL,
	CONSTRAINT "kit_templates_version_check" CHECK ("kit_templates"."version" >= 2),
	CONSTRAINT "kit_templates_texts_check" CHECK ("kit_templates"."dm_text" <> '' and "kit_templates"."pitch_caption" <> '' and "kit_templates"."release_caption" <> ''),
	CONSTRAINT "kit_templates_keyword_check" CHECK ("kit_templates"."auto_dm_keyword" is null or "kit_templates"."auto_dm_keyword" <> '')
);
--> statement-breakpoint
CREATE TABLE "member_kits" (
	"membership_id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"dm_text" text,
	"pitch_caption" text,
	"release_caption" text,
	"release_post_url" text,
	"release_posted_at" timestamp with time zone,
	"via" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "member_kits_via_check" CHECK ("member_kits"."via" in ('web', 'claude_code')),
	CONSTRAINT "member_kits_texts_check" CHECK (coalesce("member_kits"."dm_text", 'x') <> '' and coalesce("member_kits"."pitch_caption", 'x') <> '' and coalesce("member_kits"."release_caption", 'x') <> ''),
	CONSTRAINT "member_kits_release_check" CHECK (("member_kits"."release_post_url" is null) = ("member_kits"."release_posted_at" is null) and ("member_kits"."release_post_url" is null or "member_kits"."release_post_url" like 'https://%'))
);
--> statement-breakpoint
CREATE TABLE "release_reminders" (
	"membership_id" uuid NOT NULL,
	"release_date" date NOT NULL,
	"project_id" uuid NOT NULL,
	"reminded_at" timestamp with time zone NOT NULL,
	CONSTRAINT "release_reminders_pkey" PRIMARY KEY("membership_id","release_date")
);
--> statement-breakpoint
ALTER TABLE "notification_prefs" DROP CONSTRAINT "notification_prefs_type_check";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_type_check";--> statement-breakpoint
ALTER TABLE "kit_templates" ADD CONSTRAINT "kit_templates_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kit_templates" ADD CONSTRAINT "kit_templates_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_kits" ADD CONSTRAINT "member_kits_membership_id_project_members_id_fk" FOREIGN KEY ("membership_id") REFERENCES "public"."project_members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_kits" ADD CONSTRAINT "member_kits_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_reminders" ADD CONSTRAINT "release_reminders_membership_id_project_members_id_fk" FOREIGN KEY ("membership_id") REFERENCES "public"."project_members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_reminders" ADD CONSTRAINT "release_reminders_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "member_kits_project_idx" ON "member_kits" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "release_reminders_project_idx" ON "release_reminders" USING btree ("project_id");--> statement-breakpoint
ALTER TABLE "notification_prefs" ADD CONSTRAINT "notification_prefs_type_check" CHECK ("notification_prefs"."type" in ('invitation_received', 'invitation_suggested', 'mentioned', 'task_assigned', 'terms_waiting', 'application_received', 'application_declined', 'application_accepted', 'release_day'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_type_check" CHECK ("notifications"."type" in ('invitation_received', 'invitation_suggested', 'mentioned', 'task_assigned', 'terms_waiting', 'application_received', 'application_declined', 'application_accepted', 'release_day'));