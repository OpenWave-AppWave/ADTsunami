CREATE TABLE "library_ad" (
	"id" text PRIMARY KEY NOT NULL,
	"page_id" text NOT NULL,
	"page_name" text NOT NULL,
	"content" jsonb NOT NULL,
	"started_on" date,
	"stopped_on" date,
	"active" boolean NOT NULL,
	"eu_reach" integer,
	"picture_url" text,
	"picture" "bytea",
	"picture_state" text DEFAULT 'none' NOT NULL,
	"idea" jsonb,
	"first_seen_at" timestamp DEFAULT now() NOT NULL,
	"last_seen_at" timestamp DEFAULT now() NOT NULL,
	"followed_seen_at" timestamp,
	"followed_ended_at" timestamp,
	"keep_until" timestamp NOT NULL,
	CONSTRAINT "library_ad_picture_check" CHECK ("library_ad"."picture_state" in ('due', 'done', 'none') and ("library_ad"."picture_state" = 'done') = ("library_ad"."picture" is not null) and ("library_ad"."picture_state" = 'due') = ("library_ad"."picture_url" is not null))
);
--> statement-breakpoint
CREATE TABLE "library_call" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"at" timestamp DEFAULT now() NOT NULL,
	"by" text NOT NULL,
	"member_id" text,
	"wait_until" timestamp,
	CONSTRAINT "library_call_by_check" CHECK ("library_call"."by" in ('member', 'worker'))
);
--> statement-breakpoint
CREATE TABLE "library_page" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"followed_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"read_at" timestamp,
	"first_read_at" timestamp,
	"whole" boolean DEFAULT true NOT NULL,
	"empty_since" timestamp,
	"retry_at" timestamp,
	"failures" integer DEFAULT 0 NOT NULL,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "library_saved" (
	"ad_id" text PRIMARY KEY NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"saved_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"removed_at" timestamp
);
--> statement-breakpoint
ALTER TABLE "account_event" DROP CONSTRAINT "account_event_type_check";--> statement-breakpoint
ALTER TABLE "app_setting" DROP CONSTRAINT "app_setting_name_check";--> statement-breakpoint
ALTER TABLE "generation_cost" DROP CONSTRAINT "generation_cost_kind_check";--> statement-breakpoint
ALTER TABLE "notification" DROP CONSTRAINT "notification_kind_check";--> statement-breakpoint
ALTER TABLE "ad_brief" ADD COLUMN "inspiration_id" text;--> statement-breakpoint
ALTER TABLE "ad_brief" ADD COLUMN "foreign_runs" text[];--> statement-breakpoint
ALTER TABLE "member_preference" ADD COLUMN "library_news" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "library_page" ADD CONSTRAINT "library_page_followed_by_id_user_id_fk" FOREIGN KEY ("followed_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "library_saved" ADD CONSTRAINT "library_saved_ad_id_library_ad_id_fk" FOREIGN KEY ("ad_id") REFERENCES "public"."library_ad"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "library_saved" ADD CONSTRAINT "library_saved_saved_by_id_user_id_fk" FOREIGN KEY ("saved_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "library_ad_page_idx" ON "library_ad" USING btree ("page_id");--> statement-breakpoint
CREATE INDEX "library_ad_keep_idx" ON "library_ad" USING btree ("keep_until");--> statement-breakpoint
CREATE INDEX "library_call_at_idx" ON "library_call" USING btree ("at");--> statement-breakpoint
ALTER TABLE "ad_brief" ADD CONSTRAINT "ad_brief_inspiration_id_library_ad_id_fk" FOREIGN KEY ("inspiration_id") REFERENCES "public"."library_ad"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_event" ADD CONSTRAINT "account_event_type_check" CHECK ("account_event"."type" in ('member_created', 'invite_created', 'invite_accepted', 'invite_revoked', 'integrations_to_check', 'temporary_password_set', 'member_deactivated', 'api_key_created', 'api_key_revoked', 'assistant_connected', 'assistant_disconnected', 'app_connected', 'app_disconnected', 'member_reactivated', 'password_reset_requested', 'password_reset', 'smtp_saved', 'smtp_removed', 'smtp_unconfirmed', 'smtp_confirmed', 'temporary_password_ended', 'accounts_to_check', 'meta_connection_saved', 'meta_connection_removed', 'ad_account_removed', 'ad_account_restored', 'meta_connection_broken', 'zernio_key_saved', 'zernio_key_removed', 'zernio_webhook_set_up', 'zernio_webhook_removed', 'zernio_webhook_event', 'ad_account_disabled', 'runware_key_saved', 'runware_budget_set', 'runware_key_removed', 'lead_routing_saved', 'lead_alerts_saved', 'slack_saved', 'slack_removed', 'alert_rule_created', 'alert_rule_updated', 'alert_rule_deleted', 'team_reports_saved', 'ad_scoring_saved', 'ad_change_applied', 'ad_change_failed', 'change_notifications_saved', 'password_changed', 'openrouter_key_saved', 'openrouter_key_removed', 'openrouter_models_set', 'openrouter_budget_set', 'ai_text_set', 'goal_set', 'campaign_goal_set', 'manager_rules_set', 'autopilot_on', 'autopilot_off', 'autopilot_changed', 'offer_saved', 'offer_audited', 'build_published', 'report_logo_saved', 'report_logo_removed', 'report_color_set', 'report_approved', 'report_deleted', 'library_page_followed', 'library_page_unfollowed', 'library_ad_saved', 'library_ad_forgotten', 'library_news_set'));--> statement-breakpoint
ALTER TABLE "app_setting" ADD CONSTRAINT "app_setting_name_check" CHECK ("app_setting"."name" in ('system_smtp', 'zernio', 'deployment_id', 'zernio_webhook', 'leads_cursor_zernio', 'leads_cursor_native', 'runware', 'lead_routing', 'lead_alerts', 'slack', 'team_time_zone', 'slack_summary', 'ad_scoring', 'change_notifications', 'publish_pages', 'openrouter', 'ai_text', 'manager_rules', 'manager_autopilot_global', 'report_brand', 'worker_beat', 'library_news'));--> statement-breakpoint
ALTER TABLE "generation_cost" ADD CONSTRAINT "generation_cost_kind_check" CHECK ("generation_cost"."kind" in ('copy', 'image', 'manager', 'audit', 'builder', 'form', 'report', 'idea'));--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_kind_check" CHECK ("notification"."kind" in ('connection_broken', 'ad_account_disabled', 'lead_new', 'lead_follow_up', 'lead_sla', 'lead_meeting', 'alert_opened', 'ad_change', 'library_news'));