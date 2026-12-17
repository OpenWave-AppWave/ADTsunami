CREATE TABLE "ad_change" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"connection_id" uuid NOT NULL,
	"source" text NOT NULL,
	"ad_account_id" text NOT NULL,
	"campaign_id" text NOT NULL,
	"object_type" text NOT NULL,
	"object_id" text NOT NULL,
	"object_name" text NOT NULL,
	"field" text NOT NULL,
	"before" text NOT NULL,
	"after" text NOT NULL,
	"currency" text,
	"requested_by" text NOT NULL,
	"requested_at" timestamp DEFAULT now() NOT NULL,
	"idempotency_key" text NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"applied_at" timestamp,
	"error_code" text,
	"read_back" text,
	CONSTRAINT "ad_change_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "ad_change_object_type_check" CHECK ("ad_change"."object_type" in ('campaign', 'adset', 'ad')),
	CONSTRAINT "ad_change_field_check" CHECK ("ad_change"."field" in ('status', 'daily_budget', 'lifetime_budget')),
	CONSTRAINT "ad_change_state_check" CHECK ("ad_change"."state" in ('pending', 'applied', 'failed')),
	CONSTRAINT "ad_change_source_check" CHECK ("ad_change"."source" in ('native', 'zernio')),
	CONSTRAINT "ad_change_value_check" CHECK (case when "ad_change"."field" = 'status' then "ad_change"."after" in ('active', 'paused') else "ad_change"."object_type" <> 'ad' and "ad_change"."after" ~ '^[1-9][0-9]{0,17}$' and "ad_change"."currency" is not null end)
);
--> statement-breakpoint
ALTER TABLE "account_event" DROP CONSTRAINT "account_event_type_check";--> statement-breakpoint
ALTER TABLE "app_setting" DROP CONSTRAINT "app_setting_name_check";--> statement-breakpoint
ALTER TABLE "notification" DROP CONSTRAINT "notification_kind_check";--> statement-breakpoint
ALTER TABLE "meta_connection" ADD COLUMN "can_write" boolean;--> statement-breakpoint
ALTER TABLE "ad_change" ADD CONSTRAINT "ad_change_requested_by_user_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ad_change_one_pending_idx" ON "ad_change" USING btree ("object_id") WHERE state = 'pending';--> statement-breakpoint
CREATE INDEX "ad_change_requested_idx" ON "ad_change" USING btree ("requested_at");--> statement-breakpoint
CREATE INDEX "ad_change_member_idx" ON "ad_change" USING btree ("requested_by","requested_at");--> statement-breakpoint
CREATE INDEX "ad_change_campaign_idx" ON "ad_change" USING btree ("campaign_id","requested_at");--> statement-breakpoint
CREATE INDEX "ad_change_object_idx" ON "ad_change" USING btree ("object_id","requested_at");--> statement-breakpoint
ALTER TABLE "account_event" ADD CONSTRAINT "account_event_type_check" CHECK ("account_event"."type" in ('member_created', 'invite_created', 'invite_accepted', 'invite_revoked', 'temporary_password_set', 'member_deactivated', 'member_reactivated', 'password_reset_requested', 'password_reset', 'smtp_saved', 'smtp_removed', 'meta_connection_saved', 'meta_connection_removed', 'meta_connection_broken', 'zernio_key_saved', 'zernio_key_removed', 'zernio_webhook_set_up', 'zernio_webhook_removed', 'zernio_webhook_event', 'ad_account_disabled', 'runware_key_saved', 'runware_budget_set', 'runware_key_removed', 'lead_routing_saved', 'lead_alerts_saved', 'slack_saved', 'slack_removed', 'alert_rule_created', 'alert_rule_updated', 'alert_rule_deleted', 'team_reports_saved', 'ad_scoring_saved', 'ad_change_applied', 'ad_change_failed', 'change_notifications_saved'));--> statement-breakpoint
ALTER TABLE "app_setting" ADD CONSTRAINT "app_setting_name_check" CHECK ("app_setting"."name" in ('system_smtp', 'zernio', 'deployment_id', 'zernio_webhook', 'leads_cursor_zernio', 'leads_cursor_native', 'runware', 'lead_routing', 'lead_alerts', 'slack', 'team_time_zone', 'slack_summary', 'ad_scoring', 'change_notifications'));--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_kind_check" CHECK ("notification"."kind" in ('connection_broken', 'ad_account_disabled', 'lead_new', 'lead_follow_up', 'lead_sla', 'alert_opened', 'ad_change'));--> statement-breakpoint
-- Native connections saved before feature 014 had to hold ads_management (it was required to save one).
UPDATE "meta_connection" SET "can_write" = true WHERE "kind" = 'native';--> statement-breakpoint
-- ad_change is the history of changes to live ad accounts (constitution IV): a row starts pending, then moves once to
-- applied or failed, adding only its outcome; nothing else is ever changed or removed.
CREATE FUNCTION ad_change_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'pending' OR NEW.applied_at IS NOT NULL OR NEW.error_code IS NOT NULL OR NEW.read_back IS NOT NULL THEN
      RAISE EXCEPTION 'ad_change starts pending';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'ad_change is append-only';
  END IF;
  IF OLD.state <> 'pending' OR NEW.state NOT IN ('applied', 'failed') THEN
    RAISE EXCEPTION 'ad_change moves once, from pending to applied or failed';
  END IF;
  IF (NEW.id, NEW.connection_id, NEW.source, NEW.ad_account_id, NEW.campaign_id, NEW.object_type, NEW.object_id, NEW.object_name, NEW.field, NEW.before, NEW.after, NEW.currency, NEW.requested_by, NEW.requested_at, NEW.idempotency_key)
    IS DISTINCT FROM (OLD.id, OLD.connection_id, OLD.source, OLD.ad_account_id, OLD.campaign_id, OLD.object_type, OLD.object_id, OLD.object_name, OLD.field, OLD.before, OLD.after, OLD.currency, OLD.requested_by, OLD.requested_at, OLD.idempotency_key) THEN
    RAISE EXCEPTION 'ad_change keeps what was asked for';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER ad_change_guard
  BEFORE INSERT OR UPDATE OR DELETE ON ad_change
  FOR EACH ROW EXECUTE FUNCTION ad_change_guard();
--> statement-breakpoint
CREATE TRIGGER ad_change_no_truncate
  BEFORE TRUNCATE ON ad_change
  FOR EACH STATEMENT EXECUTE FUNCTION ad_change_guard();
