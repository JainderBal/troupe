ALTER TABLE "project_members" DROP CONSTRAINT "project_members_role_check";--> statement-breakpoint
ALTER TABLE "activities" DROP CONSTRAINT "activities_audience_check";--> statement-breakpoint
ALTER TABLE "project_members" ADD COLUMN "role_id" uuid;--> statement-breakpoint
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "project_members_role_idx" ON "project_members" USING btree ("role_id");--> statement-breakpoint
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_role_check" CHECK ("project_members"."role" in ('owner', 'member', 'joining'));--> statement-breakpoint
ALTER TABLE "activities" ADD CONSTRAINT "activities_audience_check" CHECK (("activities"."audience_kind" in ('everyone', 'members', 'owners') and "activities"."audience_user_ids" is null) or ("activities"."audience_kind" = 'users' and coalesce(cardinality("activities"."audience_user_ids"), 0) > 0));