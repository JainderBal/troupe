CREATE TABLE "outbox_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"position" bigserial NOT NULL,
	"type" text NOT NULL,
	"project_id" uuid,
	"actor_id" text NOT NULL,
	"audience" jsonb NOT NULL,
	"payload" jsonb NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"sequenced_at" timestamp with time zone,
	"relayed_at" timestamp with time zone,
	CONSTRAINT "outbox_events_position_unique" UNIQUE("position")
);
--> statement-breakpoint
CREATE TABLE "outbox_stream_events" (
	"stream" text NOT NULL,
	"sequence" bigint NOT NULL,
	"event_id" uuid NOT NULL,
	CONSTRAINT "outbox_stream_events_stream_sequence_pk" PRIMARY KEY("stream","sequence"),
	CONSTRAINT "outbox_stream_events_event_stream_key" UNIQUE("event_id","stream")
);
--> statement-breakpoint
CREATE TABLE "outbox_streams" (
	"stream" text PRIMARY KEY NOT NULL,
	"last_sequence" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "processed_events" (
	"consumer" text NOT NULL,
	"event_id" uuid NOT NULL,
	"processed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "processed_events_consumer_event_id_pk" PRIMARY KEY("consumer","event_id")
);
--> statement-breakpoint
ALTER TABLE "outbox_stream_events" ADD CONSTRAINT "outbox_stream_events_event_id_outbox_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."outbox_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "outbox_events_pending_idx" ON "outbox_events" USING btree ("position") WHERE "outbox_events"."relayed_at" is null;--> statement-breakpoint
CREATE INDEX "outbox_events_relayed_at_idx" ON "outbox_events" USING btree ("relayed_at");--> statement-breakpoint
CREATE INDEX "processed_events_processed_at_idx" ON "processed_events" USING btree ("processed_at");