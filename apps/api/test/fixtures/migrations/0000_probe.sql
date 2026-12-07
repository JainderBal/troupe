CREATE TABLE "migration_probe" (
	"id" integer PRIMARY KEY NOT NULL
);
--> statement-breakpoint
INSERT INTO "migration_probe" ("id") VALUES (1);
