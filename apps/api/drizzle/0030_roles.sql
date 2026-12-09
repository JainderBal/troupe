CREATE TABLE "roles" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"pay_kind" text NOT NULL,
	"pay_bps" integer,
	"pay_cents" bigint,
	"pay_currency" text,
	"slots" integer NOT NULL,
	"adults_only" boolean NOT NULL,
	"in_person" boolean NOT NULL,
	"location" text,
	"questions" text[] NOT NULL,
	"video_required" boolean NOT NULL,
	"status" text NOT NULL,
	"position" text collate "C" NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "roles_pay_check" CHECK (("roles"."pay_kind" = 'share'
          and "roles"."pay_bps" is not null and "roles"."pay_bps" between 1 and 10000
          and "roles"."pay_cents" is null and "roles"."pay_currency" is null)
        or ("roles"."pay_kind" = 'fixed' and "roles"."pay_bps" is null
          and "roles"."pay_cents" is not null and "roles"."pay_cents" between 1 and 1000000000000
          and "roles"."pay_currency" is not null
          and "roles"."pay_currency" in ('usd', 'cad', 'eur', 'gbp', 'aud'))
        or ("roles"."pay_kind" = 'credit' and "roles"."pay_bps" is null
          and "roles"."pay_cents" is null and "roles"."pay_currency" is null)),
	CONSTRAINT "roles_adults_check" CHECK ("roles"."adults_only" or ("roles"."pay_kind" = 'credit' and not "roles"."in_person")),
	CONSTRAINT "roles_location_check" CHECK (not "roles"."in_person" or "roles"."location" is not null),
	CONSTRAINT "roles_slots_check" CHECK ("roles"."slots" between 1 and 20),
	CONSTRAINT "roles_questions_check" CHECK (cardinality("roles"."questions") <= 5),
	CONSTRAINT "roles_status_check" CHECK ("roles"."status" in ('open', 'closed')),
	CONSTRAINT "roles_title_check" CHECK ("roles"."title" <> ''),
	CONSTRAINT "roles_position_check" CHECK ("roles"."position" ~ '^[0-9a-z]*[1-9a-z]$')
);
--> statement-breakpoint
ALTER TABLE "roles" ADD CONSTRAINT "roles_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "roles_project_idx" ON "roles" USING btree ("project_id","position","id");