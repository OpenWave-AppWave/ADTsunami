CREATE TABLE "ad_score" (
	"ad_id" text PRIMARY KEY NOT NULL,
	"ad_account_id" text NOT NULL,
	"badge" text NOT NULL,
	"tired" boolean DEFAULT false NOT NULL,
	"window_days" integer NOT NULL,
	"spend" numeric(20, 6) NOT NULL,
	"leads" integer NOT NULL,
	"qualified" integer NOT NULL,
	"cpl" numeric(20, 6),
	"baseline_cpl" numeric(20, 6),
	"cpq" numeric(20, 6),
	"baseline_cpq" numeric(20, 6),
	"frequency" numeric(10, 4),
	"ctr_recent" numeric(10, 8),
	"ctr_before" numeric(10, 8),
	"reasons" jsonb NOT NULL,
	"computed_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "ad_score_badge_check" CHECK ("ad_score"."badge" in ('winner', 'loser', 'neutral', 'learning'))
);
--> statement-breakpoint
CREATE TABLE "ad_window" (
	"ad_id" text NOT NULL,
	"window_key" text NOT NULL,
	"ad_account_id" text NOT NULL,
	"reach" bigint NOT NULL,
	"impressions" bigint NOT NULL,
	"read_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "ad_window_ad_id_window_key_pk" PRIMARY KEY("ad_id","window_key")
);
--> statement-breakpoint
ALTER TABLE "account_event" DROP CONSTRAINT "account_event_type_check";--> statement-breakpoint
ALTER TABLE "app_setting" DROP CONSTRAINT "app_setting_name_check";--> statement-breakpoint
ALTER TABLE "ad_account" ADD COLUMN "scored_at" timestamp;--> statement-breakpoint
ALTER TABLE "ad_score" ADD CONSTRAINT "ad_score_ad_id_ad_id_fk" FOREIGN KEY ("ad_id") REFERENCES "public"."ad"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_score" ADD CONSTRAINT "ad_score_ad_account_id_ad_account_id_fk" FOREIGN KEY ("ad_account_id") REFERENCES "public"."ad_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_window" ADD CONSTRAINT "ad_window_ad_account_id_ad_account_id_fk" FOREIGN KEY ("ad_account_id") REFERENCES "public"."ad_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ad_score_account_idx" ON "ad_score" USING btree ("ad_account_id","badge");--> statement-breakpoint
CREATE INDEX "ad_window_account_idx" ON "ad_window" USING btree ("ad_account_id","window_key");--> statement-breakpoint
ALTER TABLE "account_event" ADD CONSTRAINT "account_event_type_check" CHECK ("account_event"."type" in ('member_created', 'invite_created', 'invite_accepted', 'invite_revoked', 'temporary_password_set', 'member_deactivated', 'member_reactivated', 'password_reset_requested', 'password_reset', 'smtp_saved', 'smtp_removed', 'meta_connection_saved', 'meta_connection_removed', 'meta_connection_broken', 'zernio_key_saved', 'zernio_key_removed', 'zernio_webhook_set_up', 'zernio_webhook_removed', 'zernio_webhook_event', 'ad_account_disabled', 'runware_key_saved', 'runware_budget_set', 'runware_key_removed', 'lead_routing_saved', 'lead_alerts_saved', 'slack_saved', 'slack_removed', 'alert_rule_created', 'alert_rule_updated', 'alert_rule_deleted', 'team_reports_saved', 'ad_scoring_saved'));--> statement-breakpoint
ALTER TABLE "app_setting" ADD CONSTRAINT "app_setting_name_check" CHECK ("app_setting"."name" in ('system_smtp', 'zernio', 'deployment_id', 'zernio_webhook', 'leads_cursor_zernio', 'leads_cursor_native', 'runware', 'lead_routing', 'lead_alerts', 'slack', 'team_time_zone', 'slack_summary', 'ad_scoring'));