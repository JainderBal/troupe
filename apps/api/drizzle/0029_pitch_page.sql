-- Written by hand: drizzle-kit asks whether a column was renamed, and cannot be asked here. The
-- story becomes the plan (#90), with every project's text kept.
ALTER TABLE "projects" RENAME COLUMN "story" TO "plan";--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "pitch_video_url" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "page_status" text DEFAULT 'draft' NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "page_token" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "page_opened_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "page_closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_page_token_key" UNIQUE("page_token");--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_page_check" CHECK (("projects"."page_status" = 'draft' and "projects"."page_token" is null and "projects"."page_opened_at" is null and "projects"."page_closed_at" is null)
        or ("projects"."page_status" = 'open' and "projects"."page_token" is not null and "projects"."page_opened_at" is not null and "projects"."page_closed_at" is null)
        or ("projects"."page_status" = 'closed' and "projects"."page_token" is not null and "projects"."page_opened_at" is not null and "projects"."page_closed_at" is not null));