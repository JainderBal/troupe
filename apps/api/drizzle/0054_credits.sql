CREATE TABLE "credits" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"project_title" text NOT NULL,
	"role_title" text NOT NULL,
	"released_on" date NOT NULL,
	"ref_code" text NOT NULL,
	"hidden" boolean NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "credits_project_title_check" CHECK (char_length("credits"."project_title") between 1 and 120),
	CONSTRAINT "credits_role_title_check" CHECK (char_length("credits"."role_title") between 1 and 80),
	CONSTRAINT "credits_ref_code_check" CHECK ("credits"."ref_code" ~ '^[2-9A-HJKMNP-TV-Z]{8}$'),
	CONSTRAINT "credits_updated_at_check" CHECK ("credits"."updated_at" >= "credits"."created_at")
);
--> statement-breakpoint
ALTER TABLE "credits" ADD CONSTRAINT "credits_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credits" ADD CONSTRAINT "credits_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "credits_project_user_key" ON "credits" USING btree ("project_id","user_id");--> statement-breakpoint
CREATE INDEX "credits_user_released_on_idx" ON "credits" USING btree ("user_id","released_on","id");--> statement-breakpoint
CREATE INDEX "income_project_ref_code_idx" ON "income" USING btree ("project_id","ref_code");