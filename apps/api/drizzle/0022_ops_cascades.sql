-- Ops details and checklist items reference their task by project and task together, as messages
-- reference their channel: each stays in its task's project and goes with the task through an
-- index. Their own foreign keys to the project had none, so deleting a project scanned both
-- tables. The unique key comes first: the new foreign keys reference it.
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_scope_key" UNIQUE("project_id","id");--> statement-breakpoint
ALTER TABLE "checklist_items" DROP CONSTRAINT "checklist_items_project_id_projects_id_fk";
--> statement-breakpoint
ALTER TABLE "checklist_items" DROP CONSTRAINT "checklist_items_task_id_tasks_id_fk";
--> statement-breakpoint
ALTER TABLE "ops_details" DROP CONSTRAINT "ops_details_task_id_tasks_id_fk";
--> statement-breakpoint
ALTER TABLE "ops_details" DROP CONSTRAINT "ops_details_project_id_projects_id_fk";
--> statement-breakpoint
ALTER TABLE "checklist_items" ADD CONSTRAINT "checklist_items_task_fk" FOREIGN KEY ("project_id","task_id") REFERENCES "public"."tasks"("project_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops_details" ADD CONSTRAINT "ops_details_task_fk" FOREIGN KEY ("project_id","task_id") REFERENCES "public"."tasks"("project_id","id") ON DELETE cascade ON UPDATE no action;
