ALTER TABLE "ad_account" ADD COLUMN "parts_from" integer;--> statement-breakpoint
-- Those whose last read of their days already ran out of time.
UPDATE "ad_account" a SET "parts_from" = 0 WHERE a."last_sync_error" = 'deadline' OR EXISTS (SELECT 1 FROM "ad_backfill" b WHERE b."ad_account_id" = a."id" AND b."error" = 'deadline');
