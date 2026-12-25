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
-- Before the columns of ad_day: a running sync locks ad_account first and ad_day later, so the other order can deadlock with it.
ALTER TABLE "ad_account" ADD COLUMN "stored_since" date;
--> statement-breakpoint
-- What is known to be read by now: the last sync's 30 days, and before them as far as no day is without a row.
UPDATE "ad_account" a SET "stored_since" = coalesce(
	(SELECT max(g.day)::date + 1 FROM generate_series((SELECT min(d.day) FROM "ad_day" d WHERE d.ad_account_id = a.id)::timestamp, w.since - interval '1 day', interval '1 day') g(day)
		WHERE NOT EXISTS (SELECT 1 FROM "ad_day" d WHERE d.ad_account_id = a.id AND d.day = g.day::date)),
	least((SELECT min(d.day) FROM "ad_day" d WHERE d.ad_account_id = a.id), w.since))
FROM (SELECT id, (last_synced_at AT TIME ZONE 'UTC' AT TIME ZONE time_zone)::date - 29 since FROM "ad_account" WHERE last_synced_at IS NOT NULL) w WHERE w.id = a.id;
--> statement-breakpoint
ALTER TABLE "period_cache" ADD CONSTRAINT "period_cache_ad_account_id_ad_account_id_fk" FOREIGN KEY ("ad_account_id") REFERENCES "public"."ad_account"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ad_day" ADD COLUMN "outbound_clicks" bigint;
--> statement-breakpoint
ALTER TABLE "ad_day" ADD COLUMN "purchases" bigint;
--> statement-breakpoint
ALTER TABLE "ad_day" ADD COLUMN "purchase_value" numeric(20, 6);
