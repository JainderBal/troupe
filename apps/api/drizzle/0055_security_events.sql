CREATE TABLE "security_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"type" text NOT NULL,
	"project_id" uuid,
	"actor_id" uuid NOT NULL,
	"via" text NOT NULL,
	"details" jsonb NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	CONSTRAINT "security_events_type_check" CHECK ("security_events"."type" in ('agent_token.created', 'agent_token.first_used', 'agent_token.revoked', 'payout_account.created', 'payout_account.updated', 'payout.member_approved', 'cost.member_approved', 'project.cancel_approved', 'member.role_changed')),
	CONSTRAINT "security_events_via_check" CHECK ("security_events"."via" in ('web', 'claude_code', 'system'))
);
--> statement-breakpoint
ALTER TABLE "security_events" ADD CONSTRAINT "security_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "security_events" ADD CONSTRAINT "security_events_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "security_events_user_idx" ON "security_events" USING btree ("user_id","occurred_at","id");