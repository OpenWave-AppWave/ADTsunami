ALTER TABLE "ad" ADD COLUMN "changed_at" timestamp;--> statement-breakpoint
ALTER TABLE "adset" ADD COLUMN "end_time" timestamp;--> statement-breakpoint
ALTER TABLE "adset" ADD COLUMN "changed_at" timestamp;--> statement-breakpoint
ALTER TABLE "campaign" ADD COLUMN "changed_at" timestamp;