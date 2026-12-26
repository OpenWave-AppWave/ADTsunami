CREATE TABLE "notification_pause" (
	"channel" text PRIMARY KEY NOT NULL,
	"failures" integer NOT NULL,
	"paused_at" timestamp DEFAULT now() NOT NULL,
	"paused_until" timestamp NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app_setting" DROP CONSTRAINT "app_setting_name_check";--> statement-breakpoint
ALTER TABLE "notification" ADD COLUMN "waiting_for" text[];--> statement-breakpoint
CREATE INDEX "manager_recommendation_run_idx" ON "manager_recommendation" USING btree ("run_id");--> statement-breakpoint
ALTER TABLE "app_setting" ADD CONSTRAINT "app_setting_name_check" CHECK ("app_setting"."name" in ('system_smtp', 'zernio', 'deployment_id', 'zernio_webhook', 'leads_cursor_zernio', 'leads_cursor_native', 'runware', 'lead_routing', 'lead_alerts', 'slack', 'team_time_zone', 'slack_summary', 'ad_scoring', 'change_notifications', 'publish_pages', 'openrouter', 'ai_text', 'manager_rules', 'manager_autopilot_global', 'report_brand', 'worker_beat'));--> statement-breakpoint
-- Until now every failure counted towards giving up an archived ad, also a broken login: all start anew.
UPDATE "ad" SET "creative_failures" = 0 WHERE "creative_failures" >= 8;
