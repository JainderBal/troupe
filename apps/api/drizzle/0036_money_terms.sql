-- Edited by hand (#95): the new NOT NULL columns get every row's value first, then lose the
-- defaults that gave it (the domain sets them from then on), and every earlier version of the
-- terms lists one source, each member's own channels, kept.
CREATE TABLE "terms_sources" (
	"proposal_id" uuid NOT NULL,
	"key" text NOT NULL,
	"position" integer NOT NULL,
	"label" text NOT NULL,
	"kind" text NOT NULL,
	"receiver_id" uuid,
	CONSTRAINT "terms_sources_pkey" PRIMARY KEY("proposal_id","key"),
	CONSTRAINT "terms_sources_kind_check" CHECK ("terms_sources"."kind" in ('through_troupe', 'kept', 'settled_up')),
	CONSTRAINT "terms_sources_receiver_check" CHECK (("terms_sources"."kind" = 'settled_up') = ("terms_sources"."receiver_id" is not null)),
	CONSTRAINT "terms_sources_label_check" CHECK ("terms_sources"."label" <> '')
);
--> statement-breakpoint
CREATE TABLE "agreement_sources" (
	"agreement_id" uuid NOT NULL,
	"key" text NOT NULL,
	"position" integer NOT NULL,
	"label" text NOT NULL,
	"kind" text NOT NULL,
	"receiver_id" uuid,
	CONSTRAINT "agreement_sources_pkey" PRIMARY KEY("agreement_id","key"),
	CONSTRAINT "agreement_sources_kind_check" CHECK ("agreement_sources"."kind" in ('through_troupe', 'kept', 'settled_up')),
	CONSTRAINT "agreement_sources_receiver_check" CHECK (("agreement_sources"."kind" = 'settled_up') = ("agreement_sources"."receiver_id" is not null)),
	CONSTRAINT "agreement_sources_label_check" CHECK ("agreement_sources"."label" <> '')
);
--> statement-breakpoint
ALTER TABLE "terms_split_lines" DROP CONSTRAINT "terms_split_lines_bps_check";--> statement-breakpoint
ALTER TABLE "agreement_split_lines" DROP CONSTRAINT "agreement_split_lines_bps_check";--> statement-breakpoint
ALTER TABLE "terms_split_lines" ALTER COLUMN "bps" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "agreement_split_lines" ALTER COLUMN "bps" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "terms_proposals" ADD COLUMN "release_date" date;--> statement-breakpoint
ALTER TABLE "terms_proposals" ADD COLUMN "currency" text DEFAULT 'usd' NOT NULL;--> statement-breakpoint
ALTER TABLE "terms_proposals" ADD COLUMN "costs_repaid_first" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "terms_proposals" ADD COLUMN "concept_owner_id" uuid;--> statement-breakpoint
ALTER TABLE "terms_proposals" ADD COLUMN "leaver_rule" text DEFAULT 'keep_approved' NOT NULL;--> statement-breakpoint
ALTER TABLE "terms_split_lines" ADD COLUMN "kind" text DEFAULT 'share' NOT NULL;--> statement-breakpoint
ALTER TABLE "terms_split_lines" ADD COLUMN "cents" bigint;--> statement-breakpoint
ALTER TABLE "agreement_split_lines" ADD COLUMN "kind" text DEFAULT 'share' NOT NULL;--> statement-breakpoint
ALTER TABLE "agreement_split_lines" ADD COLUMN "cents" bigint;--> statement-breakpoint
ALTER TABLE "agreements" ADD COLUMN "release_date" date;--> statement-breakpoint
ALTER TABLE "agreements" ADD COLUMN "currency" text DEFAULT 'usd' NOT NULL;--> statement-breakpoint
ALTER TABLE "agreements" ADD COLUMN "costs_repaid_first" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "agreements" ADD COLUMN "concept_owner_id" uuid;--> statement-breakpoint
ALTER TABLE "agreements" ADD COLUMN "leaver_rule" text DEFAULT 'keep_approved' NOT NULL;--> statement-breakpoint
-- Written by hand: earlier terms are the idea of the project's creator. Agreements never change,
-- so their trigger stands aside for this one update.
UPDATE "terms_proposals" SET "concept_owner_id" = "projects"."created_by" FROM "projects" WHERE "projects"."id" = "terms_proposals"."project_id";--> statement-breakpoint
ALTER TABLE "agreements" DISABLE TRIGGER "agreements_immutable";--> statement-breakpoint
UPDATE "agreements" SET "concept_owner_id" = "projects"."created_by" FROM "projects" WHERE "projects"."id" = "agreements"."project_id";--> statement-breakpoint
ALTER TABLE "agreements" ENABLE TRIGGER "agreements_immutable";--> statement-breakpoint
ALTER TABLE "terms_proposals" ALTER COLUMN "concept_owner_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "agreements" ALTER COLUMN "concept_owner_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "terms_proposals" ALTER COLUMN "currency" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "terms_proposals" ALTER COLUMN "costs_repaid_first" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "terms_proposals" ALTER COLUMN "leaver_rule" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "agreements" ALTER COLUMN "currency" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "agreements" ALTER COLUMN "costs_repaid_first" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "agreements" ALTER COLUMN "leaver_rule" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "terms_split_lines" ALTER COLUMN "kind" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "agreement_split_lines" ALTER COLUMN "kind" DROP DEFAULT;--> statement-breakpoint
INSERT INTO "terms_sources" ("proposal_id", "key", "position", "label", "kind") SELECT "id", 'own_channels', 0, 'Each member''s own channels', 'kept' FROM "terms_proposals";--> statement-breakpoint
INSERT INTO "agreement_sources" ("agreement_id", "key", "position", "label", "kind") SELECT "id", 'own_channels', 0, 'Each member''s own channels', 'kept' FROM "agreements";--> statement-breakpoint
-- Written by hand: like an agreement's other parts, its sources never change (#17).
CREATE TRIGGER "agreement_sources_immutable" BEFORE UPDATE ON "agreement_sources" FOR EACH ROW EXECUTE FUNCTION "refuse_agreement_update"();--> statement-breakpoint
ALTER TABLE "terms_sources" ADD CONSTRAINT "terms_sources_proposal_id_terms_proposals_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."terms_proposals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terms_sources" ADD CONSTRAINT "terms_sources_receiver_id_users_id_fk" FOREIGN KEY ("receiver_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreement_sources" ADD CONSTRAINT "agreement_sources_agreement_id_agreements_id_fk" FOREIGN KEY ("agreement_id") REFERENCES "public"."agreements"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreement_sources" ADD CONSTRAINT "agreement_sources_receiver_id_users_id_fk" FOREIGN KEY ("receiver_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terms_proposals" ADD CONSTRAINT "terms_proposals_concept_owner_id_users_id_fk" FOREIGN KEY ("concept_owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreements" ADD CONSTRAINT "agreements_concept_owner_id_users_id_fk" FOREIGN KEY ("concept_owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terms_proposals" ADD CONSTRAINT "terms_proposals_currency_check" CHECK ("terms_proposals"."currency" in ('usd', 'cad', 'eur', 'gbp', 'aud'));--> statement-breakpoint
ALTER TABLE "terms_proposals" ADD CONSTRAINT "terms_proposals_leaver_rule_check" CHECK ("terms_proposals"."leaver_rule" in ('keep_approved', 'forfeit'));--> statement-breakpoint
ALTER TABLE "terms_split_lines" ADD CONSTRAINT "terms_split_lines_pay_check" CHECK (("terms_split_lines"."kind" = 'share'
          and "terms_split_lines"."bps" is not null and "terms_split_lines"."bps" between 0 and 10000
          and "terms_split_lines"."cents" is null)
        or ("terms_split_lines"."kind" = 'fixed' and "terms_split_lines"."bps" is null
          and "terms_split_lines"."cents" is not null and "terms_split_lines"."cents" between 100 and 1000000000000)
        or ("terms_split_lines"."kind" = 'credit' and "terms_split_lines"."bps" is null and "terms_split_lines"."cents" is null));--> statement-breakpoint
ALTER TABLE "agreement_split_lines" ADD CONSTRAINT "agreement_split_lines_pay_check" CHECK (("agreement_split_lines"."kind" = 'share'
          and "agreement_split_lines"."bps" is not null and "agreement_split_lines"."bps" between 0 and 10000
          and "agreement_split_lines"."cents" is null)
        or ("agreement_split_lines"."kind" = 'fixed' and "agreement_split_lines"."bps" is null
          and "agreement_split_lines"."cents" is not null and "agreement_split_lines"."cents" between 100 and 1000000000000)
        or ("agreement_split_lines"."kind" = 'credit' and "agreement_split_lines"."bps" is null and "agreement_split_lines"."cents" is null));--> statement-breakpoint
ALTER TABLE "agreements" ADD CONSTRAINT "agreements_currency_check" CHECK ("agreements"."currency" in ('usd', 'cad', 'eur', 'gbp', 'aud'));--> statement-breakpoint
ALTER TABLE "agreements" ADD CONSTRAINT "agreements_leaver_rule_check" CHECK ("agreements"."leaver_rule" in ('keep_approved', 'forfeit'));