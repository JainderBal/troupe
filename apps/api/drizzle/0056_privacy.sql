CREATE TABLE "data_exports" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"status" text NOT NULL,
	"archive" text,
	"bytes" integer,
	"created_at" timestamp with time zone NOT NULL,
	"ready_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	CONSTRAINT "data_exports_status_check" CHECK ("data_exports"."status" in ('pending', 'ready')),
	CONSTRAINT "data_exports_ready_check" CHECK (("data_exports"."status" = 'ready' and "data_exports"."archive" is not null and "data_exports"."bytes" is not null
        and "data_exports"."ready_at" is not null and "data_exports"."expires_at" is not null)
        or ("data_exports"."status" = 'pending' and "data_exports"."archive" is null and "data_exports"."bytes" is null
        and "data_exports"."ready_at" is null and "data_exports"."expires_at" is null)),
	CONSTRAINT "data_exports_bytes_check" CHECK ("data_exports"."bytes" >= 0)
);
--> statement-breakpoint
CREATE TABLE "privacy_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"email" text,
	"token_hash" text NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"done_at" timestamp with time zone,
	CONSTRAINT "privacy_requests_tokenHash_unique" UNIQUE("token_hash"),
	CONSTRAINT "privacy_requests_kind_check" CHECK ("privacy_requests"."kind" in ('export', 'erase')),
	CONSTRAINT "privacy_requests_status_check" CHECK ("privacy_requests"."status" in ('pending', 'done')),
	CONSTRAINT "privacy_requests_email_check" CHECK (("privacy_requests"."status" = 'pending') = ("privacy_requests"."email" is not null)
        and ("privacy_requests"."email" is null or char_length("privacy_requests"."email") between 3 and 254)),
	CONSTRAINT "privacy_requests_done_check" CHECK (("privacy_requests"."status" = 'done') = ("privacy_requests"."done_at" is not null)),
	CONSTRAINT "privacy_requests_token_hash_check" CHECK ("privacy_requests"."token_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "pledges" DROP CONSTRAINT "pledges_email_check";--> statement-breakpoint
ALTER TABLE "security_events" DROP CONSTRAINT "security_events_type_check";--> statement-breakpoint
ALTER TABLE "pledges" ALTER COLUMN "email" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "data_exports" ADD CONSTRAINT "data_exports_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "data_exports_user_idx" ON "data_exports" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "privacy_requests_created_idx" ON "privacy_requests" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "messages_author_idx" ON "messages" USING btree ("author_id","created_at","id");--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_email_check" CHECK ("pledges"."email" is null or char_length("pledges"."email") between 3 and 254);--> statement-breakpoint
ALTER TABLE "security_events" ADD CONSTRAINT "security_events_type_check" CHECK ("security_events"."type" in ('agent_token.created', 'agent_token.first_used', 'agent_token.revoked', 'payout_account.created', 'payout_account.updated', 'payout.member_approved', 'cost.member_approved', 'project.cancel_approved', 'member.role_changed', 'data_export.requested'));