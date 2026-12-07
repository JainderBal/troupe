CREATE TABLE "processed_webhooks" (
	"provider" text NOT NULL,
	"delivery_id" text NOT NULL,
	"processed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "processed_webhooks_provider_delivery_id_pk" PRIMARY KEY("provider","delivery_id")
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "clerk_updated_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "processed_webhooks_processed_at_idx" ON "processed_webhooks" USING btree ("processed_at");