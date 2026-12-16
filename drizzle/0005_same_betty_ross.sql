CREATE TABLE "ad_day" (
	"ad_id" text NOT NULL,
	"day" date NOT NULL,
	"ad_account_id" text NOT NULL,
	"campaign_id" text NOT NULL,
	"adset_id" text,
	"spend" numeric(20, 6) NOT NULL,
	"impressions" bigint NOT NULL,
	"clicks" bigint NOT NULL,
	"results" numeric(20, 4),
	"result_type" text,
	"fetched_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "ad_day_ad_id_day_pk" PRIMARY KEY("ad_id","day")
);
--> statement-breakpoint
CREATE TABLE "adset" (
	"id" text PRIMARY KEY NOT NULL,
	"campaign_id" text NOT NULL,
	"ad_account_id" text NOT NULL,
	"name" text NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reach_cache" (
	"key" text PRIMARY KEY NOT NULL,
	"reach" bigint,
	"fetched_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ad_day" ADD CONSTRAINT "ad_day_ad_account_id_ad_account_id_fk" FOREIGN KEY ("ad_account_id") REFERENCES "public"."ad_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ad_day_account_day_idx" ON "ad_day" USING btree ("ad_account_id","day");--> statement-breakpoint
CREATE INDEX "ad_day_campaign_day_idx" ON "ad_day" USING btree ("campaign_id","day");