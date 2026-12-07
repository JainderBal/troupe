CREATE TABLE "agreement_acceptances" (
	"agreement_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"accepted_at" timestamp with time zone NOT NULL,
	CONSTRAINT "agreement_acceptances_pkey" PRIMARY KEY("agreement_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "agreement_deliverables" (
	"agreement_id" uuid NOT NULL,
	"key" text NOT NULL,
	"position" integer NOT NULL,
	"user_id" uuid NOT NULL,
	"description" text NOT NULL,
	"quantity" integer NOT NULL,
	"due_date" date,
	CONSTRAINT "agreement_deliverables_pkey" PRIMARY KEY("agreement_id","key"),
	CONSTRAINT "agreement_deliverables_quantity_check" CHECK ("agreement_deliverables"."quantity" >= 1)
);
--> statement-breakpoint
CREATE TABLE "agreement_split_lines" (
	"agreement_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"bps" integer NOT NULL,
	CONSTRAINT "agreement_split_lines_pkey" PRIMARY KEY("agreement_id","user_id"),
	CONSTRAINT "agreement_split_lines_bps_check" CHECK ("agreement_split_lines"."bps" between 0 and 10000)
);
--> statement-breakpoint
CREATE TABLE "agreements" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"proposal_id" uuid NOT NULL,
	"proposal_version" integer NOT NULL,
	"effective_from" timestamp with time zone NOT NULL,
	"start_date" date,
	"end_date" date,
	"notes" text,
	CONSTRAINT "agreements_project_version_key" UNIQUE("project_id","version"),
	CONSTRAINT "agreements_proposal_key" UNIQUE("proposal_id"),
	CONSTRAINT "agreements_version_check" CHECK ("agreements"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "activated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "completed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agreement_acceptances" ADD CONSTRAINT "agreement_acceptances_agreement_id_agreements_id_fk" FOREIGN KEY ("agreement_id") REFERENCES "public"."agreements"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreement_acceptances" ADD CONSTRAINT "agreement_acceptances_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreement_deliverables" ADD CONSTRAINT "agreement_deliverables_agreement_id_agreements_id_fk" FOREIGN KEY ("agreement_id") REFERENCES "public"."agreements"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreement_deliverables" ADD CONSTRAINT "agreement_deliverables_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreement_split_lines" ADD CONSTRAINT "agreement_split_lines_agreement_id_agreements_id_fk" FOREIGN KEY ("agreement_id") REFERENCES "public"."agreements"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreement_split_lines" ADD CONSTRAINT "agreement_split_lines_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreements" ADD CONSTRAINT "agreements_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreements" ADD CONSTRAINT "agreements_proposal_id_terms_proposals_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."terms_proposals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_lifecycle_check" CHECK (("projects"."status" = 'forming' and "projects"."activated_at" is null and "projects"."completed_at" is null)
        or ("projects"."status" = 'active' and "projects"."activated_at" is not null and "projects"."completed_at" is null)
        or ("projects"."status" = 'done' and "projects"."activated_at" is not null and "projects"."completed_at" is not null));--> statement-breakpoint
-- Written by hand: agreements never change (#17). Updates are refused; rows go only when their
-- project is deleted.
CREATE FUNCTION "refuse_agreement_update"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'agreements never change: % rows are not updated', TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END
$$;--> statement-breakpoint
CREATE TRIGGER "agreements_immutable" BEFORE UPDATE ON "agreements" FOR EACH ROW EXECUTE FUNCTION "refuse_agreement_update"();--> statement-breakpoint
CREATE TRIGGER "agreement_deliverables_immutable" BEFORE UPDATE ON "agreement_deliverables" FOR EACH ROW EXECUTE FUNCTION "refuse_agreement_update"();--> statement-breakpoint
CREATE TRIGGER "agreement_split_lines_immutable" BEFORE UPDATE ON "agreement_split_lines" FOR EACH ROW EXECUTE FUNCTION "refuse_agreement_update"();--> statement-breakpoint
CREATE TRIGGER "agreement_acceptances_immutable" BEFORE UPDATE ON "agreement_acceptances" FOR EACH ROW EXECUTE FUNCTION "refuse_agreement_update"();
