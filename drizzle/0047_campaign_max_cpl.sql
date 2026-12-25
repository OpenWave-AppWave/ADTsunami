CREATE TABLE "campaign_goal" (
	"campaign_id" text PRIMARY KEY NOT NULL,
	"customer_value" numeric(20, 2) NOT NULL,
	"marketing_pct" numeric(5, 2) NOT NULL,
	"close_rate" numeric(5, 2) NOT NULL,
	"max_cpl" numeric(20, 2) NOT NULL,
	"alert_rule_id" uuid,
	"updated_by_id" text,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "campaign_goal_max_check" CHECK ("campaign_goal"."max_cpl" > 0)
);
--> statement-breakpoint
ALTER TABLE "campaign_goal" ADD CONSTRAINT "campaign_goal_campaign_id_campaign_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaign"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign_goal" ADD CONSTRAINT "campaign_goal_alert_rule_id_alert_rule_id_fk" FOREIGN KEY ("alert_rule_id") REFERENCES "public"."alert_rule"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign_goal" ADD CONSTRAINT "campaign_goal_updated_by_id_user_id_fk" FOREIGN KEY ("updated_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_event" DROP CONSTRAINT "account_event_type_check";--> statement-breakpoint
ALTER TABLE "account_event" ADD CONSTRAINT "account_event_type_check" CHECK ("account_event"."type" in ('member_created', 'invite_created', 'invite_accepted', 'invite_revoked', 'integrations_to_check', 'temporary_password_set', 'member_deactivated', 'api_key_created', 'api_key_revoked', 'assistant_connected', 'assistant_disconnected', 'app_connected', 'app_disconnected', 'member_reactivated', 'password_reset_requested', 'password_reset', 'smtp_saved', 'smtp_removed', 'smtp_unconfirmed', 'smtp_confirmed', 'temporary_password_ended', 'accounts_to_check', 'meta_connection_saved', 'meta_connection_removed', 'ad_account_removed', 'ad_account_restored', 'meta_connection_broken', 'zernio_key_saved', 'zernio_key_removed', 'zernio_webhook_set_up', 'zernio_webhook_removed', 'zernio_webhook_event', 'ad_account_disabled', 'runware_key_saved', 'runware_budget_set', 'runware_key_removed', 'lead_routing_saved', 'lead_alerts_saved', 'slack_saved', 'slack_removed', 'alert_rule_created', 'alert_rule_updated', 'alert_rule_deleted', 'team_reports_saved', 'ad_scoring_saved', 'ad_change_applied', 'ad_change_failed', 'change_notifications_saved', 'password_changed', 'openrouter_key_saved', 'openrouter_key_removed', 'openrouter_models_set', 'openrouter_budget_set', 'ai_text_set', 'goal_set', 'campaign_goal_set', 'manager_rules_set', 'autopilot_on', 'autopilot_off', 'autopilot_changed', 'offer_saved', 'offer_audited', 'build_published'));