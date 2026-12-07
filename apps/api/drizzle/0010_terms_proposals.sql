CREATE TABLE "terms_acceptances" (
	"proposal_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"accepted_at" timestamp with time zone NOT NULL,
	CONSTRAINT "terms_acceptances_pkey" PRIMARY KEY("proposal_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "terms_deliverables" (
	"proposal_id" uuid NOT NULL,
	"key" text NOT NULL,
	"position" integer NOT NULL,
	"user_id" uuid NOT NULL,
	"description" text NOT NULL,
	"quantity" integer NOT NULL,
	"due_date" date,
	CONSTRAINT "terms_deliverables_pkey" PRIMARY KEY("proposal_id","key"),
	CONSTRAINT "terms_deliverables_quantity_check" CHECK ("terms_deliverables"."quantity" >= 1)
);
--> statement-breakpoint
CREATE TABLE "terms_proposals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"parent_version" integer,
	"proposed_by" uuid NOT NULL,
	"status" text NOT NULL,
	"start_date" date,
	"end_date" date,
	"notes" text,
	"created_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	CONSTRAINT "terms_proposals_project_version_key" UNIQUE("project_id","version"),
	CONSTRAINT "terms_proposals_version_check" CHECK ("terms_proposals"."version" >= 1),
	CONSTRAINT "terms_proposals_status_check" CHECK ("terms_proposals"."status" in ('open', 'superseded', 'accepted', 'declined', 'withdrawn', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "terms_split_lines" (
	"proposal_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"bps" integer NOT NULL,
	CONSTRAINT "terms_split_lines_pkey" PRIMARY KEY("proposal_id","user_id"),
	CONSTRAINT "terms_split_lines_bps_check" CHECK ("terms_split_lines"."bps" between 0 and 10000)
);
--> statement-breakpoint
ALTER TABLE "terms_acceptances" ADD CONSTRAINT "terms_acceptances_proposal_id_terms_proposals_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."terms_proposals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terms_acceptances" ADD CONSTRAINT "terms_acceptances_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terms_deliverables" ADD CONSTRAINT "terms_deliverables_proposal_id_terms_proposals_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."terms_proposals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terms_deliverables" ADD CONSTRAINT "terms_deliverables_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terms_proposals" ADD CONSTRAINT "terms_proposals_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terms_proposals" ADD CONSTRAINT "terms_proposals_proposed_by_users_id_fk" FOREIGN KEY ("proposed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terms_split_lines" ADD CONSTRAINT "terms_split_lines_proposal_id_terms_proposals_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."terms_proposals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terms_split_lines" ADD CONSTRAINT "terms_split_lines_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "terms_proposals_open_key" ON "terms_proposals" USING btree ("project_id") WHERE "terms_proposals"."status" = 'open';