CREATE TABLE "agent_tokens" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"project_id" uuid,
	"prefix" text NOT NULL,
	"secret_hash" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "agent_tokens_prefix_check" CHECK ("agent_tokens"."prefix" ~ '^[a-z2-7]{8}$'),
	CONSTRAINT "agent_tokens_hash_check" CHECK ("agent_tokens"."secret_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "agent_tokens_name_check" CHECK (char_length("agent_tokens"."name") between 1 and 60),
	CONSTRAINT "agent_tokens_lifetime_check" CHECK ("agent_tokens"."expires_at" is null or "agent_tokens"."expires_at" > "agent_tokens"."created_at")
);
--> statement-breakpoint
ALTER TABLE "agent_tokens" ADD CONSTRAINT "agent_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_tokens" ADD CONSTRAINT "agent_tokens_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_tokens_prefix_idx" ON "agent_tokens" USING btree ("prefix");--> statement-breakpoint
CREATE INDEX "agent_tokens_user_idx" ON "agent_tokens" USING btree ("user_id","created_at","id");--> statement-breakpoint
CREATE INDEX "agent_tokens_project_idx" ON "agent_tokens" USING btree ("project_id","user_id");--> statement-breakpoint
CREATE INDEX "agent_tokens_revoked_idx" ON "agent_tokens" USING btree ("revoked_at") WHERE "agent_tokens"."revoked_at" is not null;--> statement-breakpoint
CREATE INDEX "agent_tokens_expires_idx" ON "agent_tokens" USING btree ("expires_at") WHERE "agent_tokens"."expires_at" is not null;