CREATE TABLE "lead_recording" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lead_id" uuid NOT NULL,
	"file_name" text NOT NULL,
	"mime" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"duration_ms" integer,
	"status" text DEFAULT 'uploading' NOT NULL,
	"error" text,
	"transcript" text,
	"segments" jsonb,
	"summary" jsonb,
	"stt_model" text,
	"llm_model" text,
	"created_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"transcribed_at" timestamp,
	CONSTRAINT "lead_recording_status_check" CHECK ("lead_recording"."status" in ('uploading', 'uploaded', 'processing', 'done', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "account_event" DROP CONSTRAINT "account_event_type_check";--> statement-breakpoint
ALTER TABLE "app_setting" DROP CONSTRAINT "app_setting_name_check";--> statement-breakpoint
ALTER TABLE "lead_event" DROP CONSTRAINT "lead_event_type_check";--> statement-breakpoint
ALTER TABLE "lead_recording" ADD CONSTRAINT "lead_recording_lead_id_lead_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."lead"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_recording" ADD CONSTRAINT "lead_recording_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "lead_recording_lead_idx" ON "lead_recording" USING btree ("lead_id","created_at");--> statement-breakpoint
ALTER TABLE "account_event" ADD CONSTRAINT "account_event_type_check" CHECK ("account_event"."type" in ('member_created', 'invite_created', 'invite_accepted', 'invite_revoked', 'temporary_password_set', 'member_deactivated', 'member_reactivated', 'password_reset_requested', 'password_reset', 'smtp_saved', 'smtp_removed', 'meta_connection_saved', 'meta_connection_removed', 'ad_account_removed', 'ad_account_restored', 'meta_connection_broken', 'zernio_key_saved', 'zernio_key_removed', 'zernio_webhook_set_up', 'zernio_webhook_removed', 'zernio_webhook_event', 'ad_account_disabled', 'runware_key_saved', 'runware_budget_set', 'runware_key_removed', 'lead_routing_saved', 'lead_alerts_saved', 'slack_saved', 'slack_removed', 'alert_rule_created', 'alert_rule_updated', 'alert_rule_deleted', 'team_reports_saved', 'ad_scoring_saved', 'ad_change_applied', 'ad_change_failed', 'change_notifications_saved', 'password_changed', 'openrouter_key_saved', 'openrouter_key_removed', 'openrouter_models_set'));--> statement-breakpoint
ALTER TABLE "app_setting" ADD CONSTRAINT "app_setting_name_check" CHECK ("app_setting"."name" in ('system_smtp', 'zernio', 'deployment_id', 'zernio_webhook', 'leads_cursor_zernio', 'leads_cursor_native', 'runware', 'lead_routing', 'lead_alerts', 'slack', 'team_time_zone', 'slack_summary', 'ad_scoring', 'change_notifications', 'publish_pages', 'openrouter'));--> statement-breakpoint
ALTER TABLE "lead_event" ADD CONSTRAINT "lead_event_type_check" CHECK ("lead_event"."type" in ('stage', 'owner', 'crm', 'value', 'note', 'contact', 'erased', 'imported', 'follow_up', 'meeting', 'recording'));