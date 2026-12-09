CREATE TABLE "task_counters" (
	"project_id" uuid PRIMARY KEY NOT NULL,
	"last_number" integer NOT NULL,
	CONSTRAINT "task_counters_last_number_check" CHECK ("task_counters"."last_number" >= 1)
);
--> statement-breakpoint
-- Written by hand: tasks made before #28 get numbers in each project, in the order they were
-- made, and each project's counter starts at its last one, so no number is given twice.
ALTER TABLE "tasks" ADD COLUMN "number" integer;--> statement-breakpoint
UPDATE "tasks" SET "number" = "numbered"."number"
FROM (
	SELECT "id", row_number() OVER (PARTITION BY "project_id" ORDER BY "created_at", "id") AS "number"
	FROM "tasks"
) AS "numbered"
WHERE "tasks"."id" = "numbered"."id";--> statement-breakpoint
ALTER TABLE "tasks" ALTER COLUMN "number" SET NOT NULL;--> statement-breakpoint
INSERT INTO "task_counters" ("project_id", "last_number")
SELECT "project_id", max("number") FROM "tasks" GROUP BY "project_id";--> statement-breakpoint
ALTER TABLE "task_counters" ADD CONSTRAINT "task_counters_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "tasks_number_idx" ON "tasks" USING btree ("project_id","number");--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_number_check" CHECK ("tasks"."number" >= 1);
