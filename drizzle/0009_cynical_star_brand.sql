CREATE TABLE "ad_media" (
	"ad_id" text NOT NULL,
	"position" integer NOT NULL,
	"bytes" "bytea" NOT NULL,
	"type" text NOT NULL,
	"fetched_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "ad_media_ad_id_position_pk" PRIMARY KEY("ad_id","position"),
	CONSTRAINT "ad_media_position_check" CHECK ("ad_media"."position" between 0 and 10)
);
--> statement-breakpoint
ALTER TABLE "ad" ADD COLUMN "status" text;--> statement-breakpoint
ALTER TABLE "ad" ADD COLUMN "creative" jsonb;--> statement-breakpoint
ALTER TABLE "ad" ADD COLUMN "creative_fetched_at" timestamp;--> statement-breakpoint
ALTER TABLE "ad" ADD COLUMN "creative_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "ad" ADD COLUMN "creative_retry_at" timestamp;--> statement-breakpoint
ALTER TABLE "ad_media" ADD CONSTRAINT "ad_media_ad_id_ad_id_fk" FOREIGN KEY ("ad_id") REFERENCES "public"."ad"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ad_account_idx" ON "ad" USING btree ("ad_account_id");