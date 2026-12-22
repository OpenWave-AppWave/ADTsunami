-- Codes live 15 minutes; one made before has no address to work for.
DELETE FROM "connection_code";--> statement-breakpoint
ALTER TABLE "connection_code" ADD COLUMN "base_url" text NOT NULL;