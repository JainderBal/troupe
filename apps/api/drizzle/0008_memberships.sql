-- Members from before #14 get a random referral code, drawn per row (the subquery refers to the
-- row, so it runs for each one), before the column becomes required.
ALTER TABLE "project_members" ADD COLUMN "ref_code" text;--> statement-breakpoint
UPDATE "project_members" SET "ref_code" = (
  SELECT string_agg(substr('23456789ABCDEFGHJKMNPQRSTVWXYZ', 1 + floor(random() * 30)::int, 1), '')
  FROM generate_series(1, 8)
  WHERE "project_members"."id" IS NOT NULL
);--> statement-breakpoint
ALTER TABLE "project_members" ALTER COLUMN "ref_code" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "project_members" ADD COLUMN "left_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_ref_code_key" UNIQUE("ref_code");
