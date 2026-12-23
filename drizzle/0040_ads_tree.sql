ALTER TABLE "ad" ADD COLUMN "own_status" text;--> statement-breakpoint
ALTER TABLE "ad" ADD COLUMN "effective_status" text;--> statement-breakpoint
ALTER TABLE "ad" ADD COLUMN "status_at" timestamp;--> statement-breakpoint
ALTER TABLE "adset" ADD COLUMN "own_status" text;--> statement-breakpoint
ALTER TABLE "adset" ADD COLUMN "effective_status" text;--> statement-breakpoint
ALTER TABLE "adset" ADD COLUMN "status_at" timestamp;--> statement-breakpoint
ALTER TABLE "adset" ADD COLUMN "daily_budget" numeric(20, 2);--> statement-breakpoint
ALTER TABLE "adset" ADD COLUMN "lifetime_budget" numeric(20, 2);--> statement-breakpoint
CREATE INDEX "adset_account_idx" ON "adset" USING btree ("ad_account_id");--> statement-breakpoint
ALTER TABLE "ad" ADD CONSTRAINT "ad_own_status_check" CHECK ("ad"."own_status" in ('active', 'paused', 'archived', 'deleted'));--> statement-breakpoint
ALTER TABLE "adset" ADD CONSTRAINT "adset_own_status_check" CHECK ("adset"."own_status" in ('active', 'paused', 'archived', 'deleted'));