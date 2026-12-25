CREATE TABLE "report" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ad_account_id" text NOT NULL,
	"account_name" text NOT NULL,
	"since" date NOT NULL,
	"until" date NOT NULL,
	"template" text NOT NULL,
	"locale" text NOT NULL,
	"frozen" jsonb NOT NULL,
	"comment" text DEFAULT '' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"state" text DEFAULT 'draft' NOT NULL,
	"error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"size_bytes" integer,
	"created_by_id" text,
	"author" text NOT NULL,
	"approved_by_id" text,
	"approved_at" timestamp,
	"made_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "report_state_check" CHECK ("report"."state" in ('draft', 'waiting', 'making', 'ready', 'failed', 'expired') and ("report"."state" = 'failed') = ("report"."error" is not null) and ("report"."state" = 'draft') = ("report"."approved_at" is null)),
	CONSTRAINT "report_template_check" CHECK ("report"."template" in ('client', 'team') and "report"."locale" in ('pl', 'en'))
);
--> statement-breakpoint
ALTER TABLE "account_event" DROP CONSTRAINT "account_event_type_check";--> statement-breakpoint
ALTER TABLE "app_setting" DROP CONSTRAINT "app_setting_name_check";--> statement-breakpoint
ALTER TABLE "generation_cost" DROP CONSTRAINT "generation_cost_kind_check";--> statement-breakpoint
ALTER TABLE "report" ADD CONSTRAINT "report_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report" ADD CONSTRAINT "report_approved_by_id_user_id_fk" FOREIGN KEY ("approved_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "report_created_idx" ON "report" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "account_event" ADD CONSTRAINT "account_event_type_check" CHECK ("account_event"."type" in ('member_created', 'invite_created', 'invite_accepted', 'invite_revoked', 'integrations_to_check', 'temporary_password_set', 'member_deactivated', 'api_key_created', 'api_key_revoked', 'assistant_connected', 'assistant_disconnected', 'app_connected', 'app_disconnected', 'member_reactivated', 'password_reset_requested', 'password_reset', 'smtp_saved', 'smtp_removed', 'smtp_unconfirmed', 'smtp_confirmed', 'temporary_password_ended', 'accounts_to_check', 'meta_connection_saved', 'meta_connection_removed', 'ad_account_removed', 'ad_account_restored', 'meta_connection_broken', 'zernio_key_saved', 'zernio_key_removed', 'zernio_webhook_set_up', 'zernio_webhook_removed', 'zernio_webhook_event', 'ad_account_disabled', 'runware_key_saved', 'runware_budget_set', 'runware_key_removed', 'lead_routing_saved', 'lead_alerts_saved', 'slack_saved', 'slack_removed', 'alert_rule_created', 'alert_rule_updated', 'alert_rule_deleted', 'team_reports_saved', 'ad_scoring_saved', 'ad_change_applied', 'ad_change_failed', 'change_notifications_saved', 'password_changed', 'openrouter_key_saved', 'openrouter_key_removed', 'openrouter_models_set', 'openrouter_budget_set', 'ai_text_set', 'goal_set', 'campaign_goal_set', 'manager_rules_set', 'autopilot_on', 'autopilot_off', 'autopilot_changed', 'offer_saved', 'offer_audited', 'build_published', 'report_logo_saved', 'report_logo_removed', 'report_color_set', 'report_approved', 'report_deleted'));--> statement-breakpoint
ALTER TABLE "app_setting" ADD CONSTRAINT "app_setting_name_check" CHECK ("app_setting"."name" in ('system_smtp', 'zernio', 'deployment_id', 'zernio_webhook', 'leads_cursor_zernio', 'leads_cursor_native', 'runware', 'lead_routing', 'lead_alerts', 'slack', 'team_time_zone', 'slack_summary', 'ad_scoring', 'change_notifications', 'publish_pages', 'openrouter', 'ai_text', 'manager_rules', 'manager_autopilot_global', 'report_brand'));--> statement-breakpoint
ALTER TABLE "generation_cost" ADD CONSTRAINT "generation_cost_kind_check" CHECK ("generation_cost"."kind" in ('copy', 'image', 'manager', 'audit', 'builder', 'form', 'report'));