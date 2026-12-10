CREATE TABLE "offers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"status" text NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"price_cents" bigint NOT NULL,
	"thank_you_url" text,
	"source_key" text,
	"currency" text,
	"activated_at" timestamp with time zone,
	"archived_at" timestamp with time zone,
	"stripe_product_id" text,
	"stripe_price_id" text,
	"stripe_price_cents" bigint,
	"synced_version" integer,
	"version" integer NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "offers_status_check" CHECK ("offers"."status" in ('draft', 'active', 'archived')),
	CONSTRAINT "offers_title_check" CHECK (char_length("offers"."title") between 1 and 120),
	CONSTRAINT "offers_description_check" CHECK (char_length("offers"."description") between 1 and 2000),
	CONSTRAINT "offers_price_check" CHECK ("offers"."price_cents" between 100 and 1000000),
	CONSTRAINT "offers_thank_you_url_check" CHECK ("offers"."thank_you_url" like 'https://%' and char_length("offers"."thank_you_url") <= 500),
	CONSTRAINT "offers_source_key_check" CHECK (char_length("offers"."source_key") between 1 and 64),
	CONSTRAINT "offers_currency_check" CHECK ("offers"."currency" in ('usd', 'cad', 'eur', 'gbp', 'aud')),
	CONSTRAINT "offers_sale_check" CHECK (("offers"."activated_at" is null) = ("offers"."currency" is null)
        and ("offers"."activated_at" is null or "offers"."source_key" is not null)
        and ("offers"."status" <> 'active' or "offers"."activated_at" is not null)),
	CONSTRAINT "offers_archived_check" CHECK (("offers"."status" = 'archived') = ("offers"."archived_at" is not null)),
	CONSTRAINT "offers_stripe_check" CHECK (("offers"."stripe_product_id" is null) = ("offers"."stripe_price_id" is null)
        and ("offers"."stripe_price_id" is null) = ("offers"."stripe_price_cents" is null)
        and ("offers"."stripe_price_id" is null) = ("offers"."synced_version" is null)
        and ("offers"."stripe_product_id" is null
          or "offers"."stripe_product_id" = 'troupe_offer_' || "offers"."id"::text)
        and ("offers"."stripe_price_id" is null or "offers"."stripe_price_id" ~ '^price_[A-Za-z0-9_]+$')
        and ("offers"."stripe_price_cents" is null or "offers"."stripe_price_cents" between 100 and 1000000)
        and ("offers"."synced_version" is null or "offers"."synced_version" between 1 and "offers"."version")),
	CONSTRAINT "offers_version_check" CHECK ("offers"."version" >= 1),
	CONSTRAINT "offers_updated_at_check" CHECK ("offers"."updated_at" >= "offers"."created_at")
);
--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "offers_project_id_created_at_id_idx" ON "offers" USING btree ("project_id","created_at","id");