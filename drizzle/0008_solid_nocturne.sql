ALTER TABLE "meta_connection" ADD COLUMN "zernio_profile_id" text;--> statement-breakpoint
ALTER TABLE "meta_connection" ADD COLUMN "zernio_mode" text;--> statement-breakpoint
ALTER TABLE "zernio_connect" ADD COLUMN "profile_id" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "zernio_connect" ADD COLUMN "mode" text DEFAULT 'business' NOT NULL;--> statement-breakpoint
-- Existing Zernio logins were business logins on the deployment's profile.
UPDATE "meta_connection" SET "zernio_mode" = 'business', "zernio_profile_id" = (SELECT ("value"::json->>'profileId') FROM "app_setting" WHERE "name" = 'zernio') WHERE "kind" = 'zernio';
