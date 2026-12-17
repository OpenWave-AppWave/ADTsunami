CREATE TABLE "alert" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rule_id" uuid NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" text NOT NULL,
	"value" numeric(20, 4) NOT NULL,
	"threshold" numeric(20, 4) NOT NULL,
	"opened_at" timestamp DEFAULT now() NOT NULL,
	"resolved_at" timestamp,
	"notified_at" timestamp,
	"snoozed_until" timestamp,
	CONSTRAINT "alert_subject_type_check" CHECK ("alert"."subject_type" in ('account', 'campaign'))
);
--> statement-breakpoint
CREATE TABLE "alert_rule" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"scope_account_id" text,
	"scope_campaign_id" text,
	"threshold" numeric(20, 4) NOT NULL,
	"window_days" integer DEFAULT 7 NOT NULL,
	"channels" text[] DEFAULT '{email}' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by_id" text,
	"updated_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "alert_rule_kind_check" CHECK ("alert_rule"."kind" in ('cpl_above', 'spend_no_leads', 'frequency_above', 'budget_ending', 'cost_per_qualified_above')),
	CONSTRAINT "alert_rule_window_check" CHECK ("alert_rule"."window_days" in (1, 3, 7)),
	CONSTRAINT "alert_rule_channels_check" CHECK ("alert_rule"."channels" <@ array['email', 'slack']::text[]),
	CONSTRAINT "alert_rule_scope_check" CHECK ("alert_rule"."scope_campaign_id" is null or "alert_rule"."scope_account_id" is not null),
	CONSTRAINT "alert_rule_threshold_check" CHECK ("alert_rule"."threshold" > 0)
);
--> statement-breakpoint
CREATE TABLE "campaign_reach" (
	"ad_account_id" text NOT NULL,
	"window_days" integer NOT NULL,
	"day" date NOT NULL,
	"campaigns" jsonb NOT NULL,
	"fetched_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "campaign_reach_ad_account_id_window_days_day_pk" PRIMARY KEY("ad_account_id","window_days","day")
);
--> statement-breakpoint
CREATE TABLE "digest_sent" (
	"user_id" text NOT NULL,
	"period_key" text NOT NULL,
	"attempts" integer DEFAULT 1 NOT NULL,
	"attempted_at" timestamp DEFAULT now() NOT NULL,
	"sent_at" timestamp,
	CONSTRAINT "digest_sent_user_id_period_key_pk" PRIMARY KEY("user_id","period_key")
);
--> statement-breakpoint
ALTER TABLE "account_event" DROP CONSTRAINT "account_event_type_check";--> statement-breakpoint
ALTER TABLE "app_setting" DROP CONSTRAINT "app_setting_name_check";--> statement-breakpoint
ALTER TABLE "notification" DROP CONSTRAINT "notification_kind_check";--> statement-breakpoint
ALTER TABLE "ad_account" ADD COLUMN "spend_cap_minor" bigint;--> statement-breakpoint
ALTER TABLE "campaign" ADD COLUMN "daily_budget" numeric(20, 2);--> statement-breakpoint
ALTER TABLE "campaign" ADD COLUMN "lifetime_budget" numeric(20, 2);--> statement-breakpoint
ALTER TABLE "campaign" ADD COLUMN "budget_remaining" numeric(20, 2);--> statement-breakpoint
ALTER TABLE "alert" ADD CONSTRAINT "alert_rule_id_alert_rule_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."alert_rule"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alert_rule" ADD CONSTRAINT "alert_rule_scope_account_id_ad_account_id_fk" FOREIGN KEY ("scope_account_id") REFERENCES "public"."ad_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alert_rule" ADD CONSTRAINT "alert_rule_scope_campaign_id_campaign_id_fk" FOREIGN KEY ("scope_campaign_id") REFERENCES "public"."campaign"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alert_rule" ADD CONSTRAINT "alert_rule_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alert_rule" ADD CONSTRAINT "alert_rule_updated_by_id_user_id_fk" FOREIGN KEY ("updated_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign_reach" ADD CONSTRAINT "campaign_reach_ad_account_id_ad_account_id_fk" FOREIGN KEY ("ad_account_id") REFERENCES "public"."ad_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "digest_sent" ADD CONSTRAINT "digest_sent_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "alert_open_idx" ON "alert" USING btree ("rule_id","subject_type","subject_id") WHERE resolved_at is null;--> statement-breakpoint
CREATE INDEX "alert_resolved_idx" ON "alert" USING btree ("resolved_at");--> statement-breakpoint
ALTER TABLE "account_event" ADD CONSTRAINT "account_event_type_check" CHECK ("account_event"."type" in ('member_created', 'invite_created', 'invite_accepted', 'invite_revoked', 'temporary_password_set', 'member_deactivated', 'member_reactivated', 'password_reset_requested', 'password_reset', 'smtp_saved', 'smtp_removed', 'meta_connection_saved', 'meta_connection_removed', 'meta_connection_broken', 'zernio_key_saved', 'zernio_key_removed', 'zernio_webhook_set_up', 'zernio_webhook_removed', 'zernio_webhook_event', 'ad_account_disabled', 'runware_key_saved', 'runware_budget_set', 'runware_key_removed', 'lead_routing_saved', 'lead_alerts_saved', 'slack_saved', 'slack_removed', 'alert_rule_created', 'alert_rule_updated', 'alert_rule_deleted', 'team_reports_saved'));--> statement-breakpoint
ALTER TABLE "app_setting" ADD CONSTRAINT "app_setting_name_check" CHECK ("app_setting"."name" in ('system_smtp', 'zernio', 'deployment_id', 'zernio_webhook', 'leads_cursor_zernio', 'leads_cursor_native', 'runware', 'lead_routing', 'lead_alerts', 'slack', 'team_time_zone', 'slack_summary'));--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_kind_check" CHECK ("notification"."kind" in ('connection_broken', 'ad_account_disabled', 'lead_new', 'lead_follow_up', 'lead_sla', 'alert_opened'));