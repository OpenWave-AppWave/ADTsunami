DROP INDEX "lead_ad_account_idx";--> statement-breakpoint
CREATE INDEX "lead_account_created_idx" ON "lead" USING btree ("ad_account_id","created_time");