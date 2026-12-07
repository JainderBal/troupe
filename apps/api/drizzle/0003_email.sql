CREATE TABLE "email_suppressions" (
	"recipient_hash" text PRIMARY KEY NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "email_suppressions_reason_check" CHECK ("email_suppressions"."reason" in ('unsubscribed', 'bounced', 'complained'))
);
--> statement-breakpoint
CREATE TABLE "emails" (
	"id" uuid PRIMARY KEY NOT NULL,
	"template" text NOT NULL,
	"source" text NOT NULL,
	"recipient_hash" text NOT NULL,
	"to_address" text,
	"subject" text,
	"text_body" text,
	"html_body" text,
	"status" text NOT NULL,
	"provider" text,
	"provider_message_id" text,
	"error" text,
	"created_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "emails_source_check" CHECK ("emails"."source" in ('app', 'public_form')),
	CONSTRAINT "emails_status_check" CHECK ("emails"."status" in ('queued', 'sent', 'skipped', 'failed'))
);
--> statement-breakpoint
CREATE INDEX "emails_recipient_idx" ON "emails" USING btree ("recipient_hash","source","created_at");--> statement-breakpoint
CREATE INDEX "emails_created_at_idx" ON "emails" USING btree ("created_at");