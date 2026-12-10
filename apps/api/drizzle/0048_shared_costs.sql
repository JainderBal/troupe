CREATE TABLE "cost_approvals" (
	"cost_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"user_id" uuid NOT NULL,
	"approved_at" timestamp with time zone NOT NULL,
	CONSTRAINT "cost_approvals_pkey" PRIMARY KEY("cost_id","version","user_id")
);
--> statement-breakpoint
CREATE TABLE "cost_shares" (
	"cost_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"amount_cents" integer NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "cost_shares_pkey" PRIMARY KEY("cost_id","user_id"),
	CONSTRAINT "cost_shares_amount_check" CHECK ("cost_shares"."amount_cents" >= 0)
);
--> statement-breakpoint
CREATE TABLE "costs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid,
	"proposed_by" uuid NOT NULL,
	"purpose" text NOT NULL,
	"total_cents" integer NOT NULL,
	"currency" text NOT NULL,
	"deadline" timestamp with time zone NOT NULL,
	"buyer_id" uuid NOT NULL,
	"receipt_required" boolean NOT NULL,
	"version" integer NOT NULL,
	"version_by" uuid NOT NULL,
	"status" text NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"reason" text,
	"lapse_reason" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "costs_status_check" CHECK ("costs"."status" in ('open', 'approved', 'declined', 'cancelled')),
	CONSTRAINT "costs_purpose_check" CHECK (char_length("costs"."purpose") between 1 and 200),
	CONSTRAINT "costs_total_check" CHECK ("costs"."total_cents" >= 100),
	CONSTRAINT "costs_currency_check" CHECK ("costs"."currency" in ('usd', 'cad', 'eur', 'gbp', 'aud')),
	CONSTRAINT "costs_version_check" CHECK ("costs"."version" >= 1),
	CONSTRAINT "costs_decided_check" CHECK (("costs"."status" = 'open') = ("costs"."decided_at" is null)
        and ("costs"."status" = 'open' or "costs"."lapse_reason" is not null) = ("costs"."decided_by" is null)),
	CONSTRAINT "costs_reason_check" CHECK (("costs"."status" in ('declined', 'cancelled') and "costs"."lapse_reason" is null)
          = ("costs"."reason" is not null)
        and ("costs"."reason" is null or char_length("costs"."reason") between 1 and 1000)),
	CONSTRAINT "costs_lapse_check" CHECK ("costs"."lapse_reason" is null or ("costs"."status" = 'cancelled'
        and "costs"."lapse_reason" in ('member_joined', 'member_left', 'project_completed',
          'project_cancelled'))),
	CONSTRAINT "costs_updated_at_check" CHECK ("costs"."updated_at" >= "costs"."created_at")
);
--> statement-breakpoint
ALTER TABLE "cost_approvals" ADD CONSTRAINT "cost_approvals_cost_id_costs_id_fk" FOREIGN KEY ("cost_id") REFERENCES "public"."costs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cost_approvals" ADD CONSTRAINT "cost_approvals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cost_shares" ADD CONSTRAINT "cost_shares_cost_id_costs_id_fk" FOREIGN KEY ("cost_id") REFERENCES "public"."costs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cost_shares" ADD CONSTRAINT "cost_shares_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "costs" ADD CONSTRAINT "costs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "costs" ADD CONSTRAINT "costs_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "costs" ADD CONSTRAINT "costs_proposed_by_users_id_fk" FOREIGN KEY ("proposed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "costs" ADD CONSTRAINT "costs_buyer_id_users_id_fk" FOREIGN KEY ("buyer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "costs" ADD CONSTRAINT "costs_version_by_users_id_fk" FOREIGN KEY ("version_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "costs" ADD CONSTRAINT "costs_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "costs_project_idx" ON "costs" USING btree ("project_id","created_at","id");--> statement-breakpoint
CREATE INDEX "costs_task_idx" ON "costs" USING btree ("task_id");