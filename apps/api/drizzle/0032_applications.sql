CREATE TABLE "applications" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	"applicant_id" uuid NOT NULL,
	"video_url" text,
	"answers" text[] NOT NULL,
	"sample_links" text[] NOT NULL,
	"adult_confirmed_at" timestamp with time zone,
	"referred_by" uuid,
	"status" text NOT NULL,
	"decline_message" text,
	"decided_at" timestamp with time zone,
	"decided_by" uuid,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "applications_status_check" CHECK ("applications"."status" in ('open', 'accepted', 'declined', 'withdrawn')),
	CONSTRAINT "applications_decided_check" CHECK ("applications"."status" = 'open' and "applications"."decided_at" is null and "applications"."decided_by" is null or "applications"."status" <> 'open' and "applications"."decided_at" is not null and "applications"."decided_by" is not null),
	CONSTRAINT "applications_decline_message_check" CHECK ("applications"."decline_message" is null or "applications"."status" = 'declined'),
	CONSTRAINT "applications_answers_check" CHECK (cardinality("applications"."answers") <= 5),
	CONSTRAINT "applications_sample_links_check" CHECK (cardinality("applications"."sample_links") <= 5)
);
--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN "scope" text DEFAULT 'project' NOT NULL;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN "application_id" uuid;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_applicant_id_users_id_fk" FOREIGN KEY ("applicant_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_referred_by_project_members_id_fk" FOREIGN KEY ("referred_by") REFERENCES "public"."project_members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "applications_open_key" ON "applications" USING btree ("project_id","applicant_id") WHERE "applications"."status" = 'open';--> statement-breakpoint
CREATE INDEX "applications_project_idx" ON "applications" USING btree ("project_id","created_at","id");--> statement-breakpoint
CREATE INDEX "applications_applicant_idx" ON "applications" USING btree ("applicant_id","created_at","id");--> statement-breakpoint
CREATE INDEX "applications_role_idx" ON "applications" USING btree ("role_id","created_at","id");--> statement-breakpoint
CREATE INDEX "applications_referred_by_idx" ON "applications" USING btree ("referred_by");--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assets_application_idx" ON "assets" USING btree ("application_id");--> statement-breakpoint
CREATE INDEX "assets_unused_application_idx" ON "assets" USING btree ("created_at") WHERE "assets"."scope" = 'application' and "assets"."application_id" is null;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_scope_check" CHECK ("assets"."scope" = 'project' and "assets"."application_id" is null or "assets"."scope" = 'application' and "assets"."kind" = 'file');