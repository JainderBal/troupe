CREATE TABLE "stripe_events" (
	"id" text PRIMARY KEY NOT NULL,
	"endpoint" text NOT NULL,
	"type" text NOT NULL,
	"account" text,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"attempts" integer NOT NULL,
	"last_error" text,
	"processed_at" timestamp with time zone,
	CONSTRAINT "stripe_events_id_check" CHECK ("stripe_events"."id" ~ '^evt_[A-Za-z0-9_]+$'),
	CONSTRAINT "stripe_events_endpoint_check" CHECK ("stripe_events"."endpoint" in ('platform', 'connect')),
	CONSTRAINT "stripe_events_account_check" CHECK (("stripe_events"."account" is null) = ("stripe_events"."endpoint" = 'platform')),
	CONSTRAINT "stripe_events_type_check" CHECK (char_length("stripe_events"."type") between 1 and 255),
	CONSTRAINT "stripe_events_status_check" CHECK ("stripe_events"."status" in ('pending', 'processed', 'ignored', 'failed')),
	CONSTRAINT "stripe_events_attempts_check" CHECK ("stripe_events"."attempts" >= 0),
	CONSTRAINT "stripe_events_last_error_check" CHECK (char_length("stripe_events"."last_error") between 1 and 1000),
	CONSTRAINT "stripe_events_processed_check" CHECK ("stripe_events"."status" not in ('processed', 'ignored') or "stripe_events"."processed_at" is not null)
);
--> statement-breakpoint
CREATE INDEX "stripe_events_processed_at_idx" ON "stripe_events" USING btree ("processed_at");