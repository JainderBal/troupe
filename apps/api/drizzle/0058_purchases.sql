CREATE TABLE "purchases" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"offer_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"status" text NOT NULL,
	"checkout_session_id" text,
	"expires_at" timestamp with time zone NOT NULL,
	"paid_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "purchases_status_check" CHECK ("purchases"."status" in ('open', 'paid', 'expired')),
	CONSTRAINT "purchases_quantity_check" CHECK ("purchases"."quantity" between 1 and 10),
	CONSTRAINT "purchases_checkout_session_id_check" CHECK ("purchases"."checkout_session_id" ~ '^cs_[A-Za-z0-9_]+$'),
	CONSTRAINT "purchases_paid_check" CHECK (("purchases"."status" = 'paid') = ("purchases"."paid_at" is not null)
        and ("purchases"."status" <> 'paid' or "purchases"."checkout_session_id" is not null)),
	CONSTRAINT "purchases_updated_at_check" CHECK ("purchases"."updated_at" >= "purchases"."created_at")
);
--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "sale_limit" integer;--> statement-breakpoint
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_offer_id_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."offers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "purchases_project_id_offer_id_idx" ON "purchases" USING btree ("project_id","offer_id");--> statement-breakpoint
CREATE INDEX "purchases_offer_id_idx" ON "purchases" USING btree ("offer_id");--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_sale_limit_check" CHECK ("offers"."sale_limit" between 1 and 100000);