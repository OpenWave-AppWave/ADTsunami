CREATE TABLE "ad_backfill" (
	"ad_account_id" text PRIMARY KEY NOT NULL,
	"status" text NOT NULL,
	"next_until" date,
	"fetched_since" date,
	"error" text,
	"failures" integer DEFAULT 0 NOT NULL,
	"wait_until" timestamp,
	"locked_until" timestamp,
	"lease" uuid,
	"requested_by_id" text,
	"requested_at" timestamp NOT NULL,
	"finished_at" timestamp,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "ad_backfill_status_check" CHECK ("ad_backfill"."status" in ('running', 'done', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "breakdown_cache" (
	"key" text PRIMARY KEY NOT NULL,
	"ad_account_id" text NOT NULL,
	"segments" jsonb NOT NULL,
	"result_type" text,
	"fetched_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ad_day" ADD COLUMN "link_clicks" bigint;--> statement-breakpoint
ALTER TABLE "ad_day" ADD COLUMN "landing_page_views" bigint;--> statement-breakpoint
ALTER TABLE "ad_day" ADD COLUMN "video_plays" bigint;--> statement-breakpoint
ALTER TABLE "ad_day" ADD COLUMN "thruplays" bigint;--> statement-breakpoint
ALTER TABLE "ad_backfill" ADD CONSTRAINT "ad_backfill_ad_account_id_ad_account_id_fk" FOREIGN KEY ("ad_account_id") REFERENCES "public"."ad_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_backfill" ADD CONSTRAINT "ad_backfill_requested_by_id_user_id_fk" FOREIGN KEY ("requested_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "breakdown_cache" ADD CONSTRAINT "breakdown_cache_ad_account_id_ad_account_id_fk" FOREIGN KEY ("ad_account_id") REFERENCES "public"."ad_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "breakdown_cache_account_idx" ON "breakdown_cache" USING btree ("ad_account_id","fetched_at");