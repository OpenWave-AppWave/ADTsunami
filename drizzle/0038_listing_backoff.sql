ALTER TABLE "meta_connection" ADD COLUMN "list_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "meta_connection" ADD COLUMN "list_retry_at" timestamp;