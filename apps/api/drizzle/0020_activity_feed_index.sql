DROP INDEX "activities_feed_idx";--> statement-breakpoint
CREATE INDEX "activities_feed_idx" ON "activities" USING btree ("project_id","created_at","id");