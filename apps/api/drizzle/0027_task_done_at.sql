ALTER TABLE "tasks" ADD COLUMN "done_at" timestamp with time zone;--> statement-breakpoint
-- Written by hand: a task done before #31 gets the time it was last changed, the closest known
-- to when it was done.
UPDATE "tasks" SET "done_at" = "updated_at" WHERE "status" = 'done';--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_done_check" CHECK (("tasks"."status" = 'done') = ("tasks"."done_at" is not null));
