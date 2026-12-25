CREATE TABLE "period_cache" (
	"ad_account_id" text NOT NULL,
	"level" text NOT NULL,
	"since" date NOT NULL,
	"until" date NOT NULL,
	"objects" jsonb NOT NULL,
	"fetched_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "period_cache_ad_account_id_level_since_until_pk" PRIMARY KEY("ad_account_id","level","since","until"),
	CONSTRAINT "period_cache_level_check" CHECK ("period_cache"."level" in ('account', 'campaign', 'adset', 'ad'))
);
--> statement-breakpoint
-- Before the columns: a running sync locks ad_account first and ad_day later, so the other order can deadlock with it.
ALTER TABLE "period_cache" ADD CONSTRAINT "period_cache_ad_account_id_ad_account_id_fk" FOREIGN KEY ("ad_account_id") REFERENCES "public"."ad_account"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ad_day" ADD COLUMN "outbound_clicks" bigint;
--> statement-breakpoint
ALTER TABLE "ad_day" ADD COLUMN "purchases" bigint;
--> statement-breakpoint
ALTER TABLE "ad_day" ADD COLUMN "purchase_value" numeric(20, 6);
