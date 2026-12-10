CREATE TABLE "campaign_rewards" (
	"id" uuid PRIMARY KEY NOT NULL,
	"campaign_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"minimum_cents" bigint NOT NULL,
	"backer_limit" integer,
	CONSTRAINT "campaign_rewards_position_check" CHECK ("campaign_rewards"."position" between 0 and 9),
	CONSTRAINT "campaign_rewards_title_check" CHECK (char_length("campaign_rewards"."title") between 1 and 80),
	CONSTRAINT "campaign_rewards_description_check" CHECK (char_length("campaign_rewards"."description") between 1 and 1000),
	CONSTRAINT "campaign_rewards_minimum_check" CHECK ("campaign_rewards"."minimum_cents" between 100 and 1000000),
	CONSTRAINT "campaign_rewards_backer_limit_check" CHECK ("campaign_rewards"."backer_limit" between 1 and 100000)
);
--> statement-breakpoint
CREATE TABLE "campaigns" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"status" text NOT NULL,
	"goal_cents" bigint NOT NULL,
	"deadline" timestamp with time zone NOT NULL,
	"source_key" text,
	"currency" text,
	"launched_at" timestamp with time zone,
	"launched_by" uuid,
	"version" integer NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "campaigns_status_check" CHECK ("campaigns"."status" in ('draft', 'live')),
	CONSTRAINT "campaigns_goal_check" CHECK ("campaigns"."goal_cents" between 100 and 100000000),
	CONSTRAINT "campaigns_source_key_check" CHECK (char_length("campaigns"."source_key") between 1 and 64),
	CONSTRAINT "campaigns_currency_check" CHECK ("campaigns"."currency" in ('usd', 'cad', 'eur', 'gbp', 'aud')),
	CONSTRAINT "campaigns_launch_check" CHECK (("campaigns"."status" = 'draft') = ("campaigns"."launched_at" is null)
        and ("campaigns"."launched_at" is null) = ("campaigns"."launched_by" is null)
        and ("campaigns"."launched_at" is null) = ("campaigns"."currency" is null)
        and ("campaigns"."launched_at" is null or "campaigns"."source_key" is not null)),
	CONSTRAINT "campaigns_version_check" CHECK ("campaigns"."version" >= 1),
	CONSTRAINT "campaigns_updated_at_check" CHECK ("campaigns"."updated_at" >= "campaigns"."created_at")
);
--> statement-breakpoint
CREATE TABLE "pledges" (
	"id" uuid PRIMARY KEY NOT NULL,
	"campaign_id" uuid NOT NULL,
	"reward_id" uuid,
	"amount_cents" bigint NOT NULL,
	"email" text NOT NULL,
	"ref_code" text,
	"status" text NOT NULL,
	"stripe_customer_id" text NOT NULL,
	"checkout_session_id" text NOT NULL,
	"checkout_expires_at" timestamp with time zone NOT NULL,
	"setup_intent_id" text,
	"payment_method_id" text,
	"link_token_hash" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"activated_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	CONSTRAINT "pledges_amount_check" CHECK ("pledges"."amount_cents" between 100 and 1000000),
	CONSTRAINT "pledges_email_check" CHECK (char_length("pledges"."email") between 3 and 254),
	CONSTRAINT "pledges_ref_code_check" CHECK ("pledges"."ref_code" ~ '^[2-9A-HJKMNP-TV-Z]{8}$'),
	CONSTRAINT "pledges_status_check" CHECK ("pledges"."status" in ('pending', 'active', 'expired', 'cancelled')),
	CONSTRAINT "pledges_customer_check" CHECK ("pledges"."stripe_customer_id" ~ '^cus_[A-Za-z0-9_]+$'),
	CONSTRAINT "pledges_checkout_check" CHECK ("pledges"."checkout_session_id" ~ '^cs_[A-Za-z0-9_]+$'),
	CONSTRAINT "pledges_setup_intent_check" CHECK ("pledges"."setup_intent_id" ~ '^seti_[A-Za-z0-9_]+$'),
	CONSTRAINT "pledges_payment_method_check" CHECK ("pledges"."payment_method_id" ~ '^pm_[A-Za-z0-9_]+$'),
	CONSTRAINT "pledges_link_token_hash_check" CHECK ("pledges"."link_token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "pledges_saved_check" CHECK ("pledges"."status" in ('pending', 'expired') or ("pledges"."setup_intent_id" is not null
        and "pledges"."payment_method_id" is not null and "pledges"."link_token_hash" is not null
        and "pledges"."activated_at" is not null)),
	CONSTRAINT "pledges_cancelled_check" CHECK (("pledges"."status" = 'cancelled') = ("pledges"."cancelled_at" is not null)),
	CONSTRAINT "pledges_updated_at_check" CHECK ("pledges"."updated_at" >= "pledges"."created_at")
);
--> statement-breakpoint
ALTER TABLE "campaign_rewards" ADD CONSTRAINT "campaign_rewards_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_launched_by_users_id_fk" FOREIGN KEY ("launched_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_reward_id_campaign_rewards_id_fk" FOREIGN KEY ("reward_id") REFERENCES "public"."campaign_rewards"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "campaign_rewards_campaign_id_position_key" ON "campaign_rewards" USING btree ("campaign_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "campaigns_project_id_key" ON "campaigns" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pledges_checkout_session_id_key" ON "pledges" USING btree ("checkout_session_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pledges_link_token_hash_key" ON "pledges" USING btree ("link_token_hash");--> statement-breakpoint
CREATE INDEX "pledges_campaign_id_status_idx" ON "pledges" USING btree ("campaign_id","status");--> statement-breakpoint
CREATE INDEX "pledges_reward_id_idx" ON "pledges" USING btree ("reward_id");