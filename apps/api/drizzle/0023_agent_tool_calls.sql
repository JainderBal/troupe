CREATE TABLE "agent_tool_calls" (
	"id" uuid PRIMARY KEY NOT NULL,
	"token_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"tool" text NOT NULL,
	"project_id" uuid,
	"outcome" text NOT NULL,
	"error_code" text,
	"duration_ms" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "agent_tool_calls_tool_check" CHECK ("agent_tool_calls"."tool" ~ '^[a-z][a-z0-9]*(_[a-z0-9]+)*$'),
	CONSTRAINT "agent_tool_calls_outcome_check" CHECK ("agent_tool_calls"."outcome" in ('ok', 'error')),
	CONSTRAINT "agent_tool_calls_error_check" CHECK (("agent_tool_calls"."outcome" = 'error') = ("agent_tool_calls"."error_code" is not null)),
	CONSTRAINT "agent_tool_calls_duration_check" CHECK ("agent_tool_calls"."duration_ms" >= 0)
);
--> statement-breakpoint
ALTER TABLE "agent_tool_calls" ADD CONSTRAINT "agent_tool_calls_token_id_agent_tokens_id_fk" FOREIGN KEY ("token_id") REFERENCES "public"."agent_tokens"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_tool_calls" ADD CONSTRAINT "agent_tool_calls_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_tool_calls_token_idx" ON "agent_tool_calls" USING btree ("token_id","created_at","id");--> statement-breakpoint
CREATE INDEX "agent_tool_calls_created_idx" ON "agent_tool_calls" USING btree ("created_at");