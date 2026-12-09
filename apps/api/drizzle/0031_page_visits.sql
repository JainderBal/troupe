CREATE TABLE "page_visit_salts" (
	"day" date PRIMARY KEY NOT NULL,
	"salt" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "page_visitors" (
	"project_id" uuid NOT NULL,
	"visitor_key" text NOT NULL,
	"counted_at" timestamp with time zone NOT NULL,
	CONSTRAINT "page_visitors_pkey" PRIMARY KEY("project_id","visitor_key")
);
--> statement-breakpoint
CREATE TABLE "page_visits" (
	"project_id" uuid NOT NULL,
	"day" date NOT NULL,
	"member_id" uuid,
	"visits" integer NOT NULL,
	CONSTRAINT "page_visits_key" UNIQUE NULLS NOT DISTINCT("project_id","day","member_id"),
	CONSTRAINT "page_visits_visits_check" CHECK ("page_visits"."visits" > 0)
);
--> statement-breakpoint
ALTER TABLE "project_members" ADD COLUMN "show_on_page" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "page_visitors" ADD CONSTRAINT "page_visitors_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_visits" ADD CONSTRAINT "page_visits_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_visits" ADD CONSTRAINT "page_visits_member_id_project_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."project_members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "page_visitors_counted_idx" ON "page_visitors" USING btree ("counted_at");--> statement-breakpoint
CREATE INDEX "page_visits_member_idx" ON "page_visits" USING btree ("member_id");