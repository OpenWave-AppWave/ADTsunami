CREATE TABLE "ad_account_goal" (
	"ad_account_id" text PRIMARY KEY NOT NULL,
	"target_cpl" numeric(20, 2),
	"profit_30d" numeric(20, 2),
	"close_rate" numeric(5, 2),
	"monthly_lead_goal" integer,
	"daily_spend_cap" numeric(20, 2),
	"weekly_spend_cap" numeric(20, 2),
	"updated_by_id" text,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "manager_autopilot" (
	"ad_account_id" text PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"actions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"max_step_pct" integer DEFAULT 20 NOT NULL,
	"cooldown_days" integer DEFAULT 3 NOT NULL,
	"max_changes_per_day" integer DEFAULT 5 NOT NULL,
	"enabled_by_id" text,
	"enabled_at" timestamp,
	"stopped_on" date,
	"stop_reason" text,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "manager_autopilot_caps_check" CHECK ("manager_autopilot"."max_step_pct" between 5 and 30 and "manager_autopilot"."cooldown_days" between 1 and 14 and "manager_autopilot"."max_changes_per_day" between 1 and 20)
);
--> statement-breakpoint
CREATE TABLE "manager_build" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ad_account_id" text,
	"offer_id" uuid,
	"inputs" jsonb NOT NULL,
	"concepts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"publish_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "manager_offer" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ad_account_id" text,
	"offer" jsonb NOT NULL,
	"created_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "manager_offer_audit" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"offer_id" uuid,
	"ad_account_id" text,
	"offer" jsonb NOT NULL,
	"result" jsonb NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"cost" numeric(12, 6) DEFAULT '0' NOT NULL,
	"created_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "manager_recommendation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ad_account_id" text NOT NULL,
	"run_id" uuid,
	"plan_date" date NOT NULL,
	"kind" text NOT NULL,
	"level" text NOT NULL,
	"object_id" text NOT NULL,
	"object_name" text NOT NULL,
	"snapshot" jsonb NOT NULL,
	"proposed" jsonb NOT NULL,
	"priority" integer NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"explanation" text,
	"explanation_model" text,
	"decided_by_id" text,
	"decided_at" timestamp,
	"dismiss_reason" text,
	"ad_change_id" uuid,
	"error_code" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "manager_recommendation_kind_check" CHECK ("manager_recommendation"."kind" in ('pause_ad', 'cut_budget', 'scale_budget', 'fix_nurture', 'refresh_creative', 'more_ads', 'new_test', 'spend_ceiling')),
	CONSTRAINT "manager_recommendation_status_check" CHECK ("manager_recommendation"."status" in ('open', 'applied', 'dismissed', 'expired', 'superseded'))
);
--> statement-breakpoint
CREATE TABLE "manager_run" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ad_account_id" text NOT NULL,
	"plan_date" date NOT NULL,
	"with_ai" boolean DEFAULT false NOT NULL,
	"focus" text,
	"model" text,
	"ai_error" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "manager_test" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ad_account_id" text NOT NULL,
	"variable" text NOT NULL,
	"hypothesis" text NOT NULL,
	"ad_a_id" text NOT NULL,
	"ad_b_id" text NOT NULL,
	"started_on" date NOT NULL,
	"ends_on" date NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"note" text,
	"created_by_id" text,
	"decided_by_id" text,
	"decided_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "manager_test_variable_check" CHECK ("manager_test"."variable" in ('hook', 'callout', 'offer', 'image', 'form', 'audience', 'other')),
	CONSTRAINT "manager_test_status_check" CHECK ("manager_test"."status" in ('running', 'won_a', 'won_b', 'no_winner', 'stopped')),
	CONSTRAINT "manager_test_ads_check" CHECK ("manager_test"."ad_a_id" <> "manager_test"."ad_b_id" and "manager_test"."ends_on" >= "manager_test"."started_on" and length("manager_test"."hypothesis") <= 500)
);
--> statement-breakpoint
ALTER TABLE "account_event" DROP CONSTRAINT "account_event_type_check";--> statement-breakpoint
ALTER TABLE "app_setting" DROP CONSTRAINT "app_setting_name_check";--> statement-breakpoint
ALTER TABLE "generation_cost" DROP CONSTRAINT "generation_cost_kind_check";--> statement-breakpoint
ALTER TABLE "ad_change" ALTER COLUMN "requested_by" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "ad_change" ADD COLUMN "actor" text DEFAULT 'member' NOT NULL;--> statement-breakpoint
ALTER TABLE "generation_cost" ADD COLUMN "provider" text DEFAULT 'runware' NOT NULL;--> statement-breakpoint
ALTER TABLE "ad_account_goal" ADD CONSTRAINT "ad_account_goal_ad_account_id_ad_account_id_fk" FOREIGN KEY ("ad_account_id") REFERENCES "public"."ad_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_account_goal" ADD CONSTRAINT "ad_account_goal_updated_by_id_user_id_fk" FOREIGN KEY ("updated_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manager_autopilot" ADD CONSTRAINT "manager_autopilot_ad_account_id_ad_account_id_fk" FOREIGN KEY ("ad_account_id") REFERENCES "public"."ad_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manager_autopilot" ADD CONSTRAINT "manager_autopilot_enabled_by_id_user_id_fk" FOREIGN KEY ("enabled_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manager_build" ADD CONSTRAINT "manager_build_ad_account_id_ad_account_id_fk" FOREIGN KEY ("ad_account_id") REFERENCES "public"."ad_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manager_build" ADD CONSTRAINT "manager_build_offer_id_manager_offer_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."manager_offer"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manager_build" ADD CONSTRAINT "manager_build_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manager_offer" ADD CONSTRAINT "manager_offer_ad_account_id_ad_account_id_fk" FOREIGN KEY ("ad_account_id") REFERENCES "public"."ad_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manager_offer" ADD CONSTRAINT "manager_offer_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manager_offer_audit" ADD CONSTRAINT "manager_offer_audit_offer_id_manager_offer_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."manager_offer"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manager_offer_audit" ADD CONSTRAINT "manager_offer_audit_ad_account_id_ad_account_id_fk" FOREIGN KEY ("ad_account_id") REFERENCES "public"."ad_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manager_offer_audit" ADD CONSTRAINT "manager_offer_audit_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manager_recommendation" ADD CONSTRAINT "manager_recommendation_ad_account_id_ad_account_id_fk" FOREIGN KEY ("ad_account_id") REFERENCES "public"."ad_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manager_recommendation" ADD CONSTRAINT "manager_recommendation_run_id_manager_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."manager_run"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manager_recommendation" ADD CONSTRAINT "manager_recommendation_decided_by_id_user_id_fk" FOREIGN KEY ("decided_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manager_run" ADD CONSTRAINT "manager_run_ad_account_id_ad_account_id_fk" FOREIGN KEY ("ad_account_id") REFERENCES "public"."ad_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manager_test" ADD CONSTRAINT "manager_test_ad_account_id_ad_account_id_fk" FOREIGN KEY ("ad_account_id") REFERENCES "public"."ad_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manager_test" ADD CONSTRAINT "manager_test_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manager_test" ADD CONSTRAINT "manager_test_decided_by_id_user_id_fk" FOREIGN KEY ("decided_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "manager_build_account_idx" ON "manager_build" USING btree ("ad_account_id","updated_at");--> statement-breakpoint
CREATE INDEX "manager_offer_account_idx" ON "manager_offer" USING btree ("ad_account_id","created_at");--> statement-breakpoint
CREATE INDEX "manager_offer_audit_account_idx" ON "manager_offer_audit" USING btree ("ad_account_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "manager_recommendation_open_idx" ON "manager_recommendation" USING btree ("ad_account_id","kind","object_id") WHERE status = 'open';--> statement-breakpoint
CREATE INDEX "manager_recommendation_account_idx" ON "manager_recommendation" USING btree ("ad_account_id","plan_date");--> statement-breakpoint
CREATE INDEX "manager_run_account_idx" ON "manager_run" USING btree ("ad_account_id","created_at");--> statement-breakpoint
CREATE INDEX "manager_test_account_idx" ON "manager_test" USING btree ("ad_account_id","started_on");--> statement-breakpoint
ALTER TABLE "account_event" ADD CONSTRAINT "account_event_type_check" CHECK ("account_event"."type" in ('member_created', 'invite_created', 'invite_accepted', 'invite_revoked', 'temporary_password_set', 'member_deactivated', 'member_reactivated', 'password_reset_requested', 'password_reset', 'smtp_saved', 'smtp_removed', 'meta_connection_saved', 'meta_connection_removed', 'ad_account_removed', 'ad_account_restored', 'meta_connection_broken', 'zernio_key_saved', 'zernio_key_removed', 'zernio_webhook_set_up', 'zernio_webhook_removed', 'zernio_webhook_event', 'ad_account_disabled', 'runware_key_saved', 'runware_budget_set', 'runware_key_removed', 'lead_routing_saved', 'lead_alerts_saved', 'slack_saved', 'slack_removed', 'alert_rule_created', 'alert_rule_updated', 'alert_rule_deleted', 'team_reports_saved', 'ad_scoring_saved', 'ad_change_applied', 'ad_change_failed', 'change_notifications_saved', 'password_changed', 'openrouter_key_saved', 'openrouter_key_removed', 'openrouter_models_set', 'openrouter_budget_set', 'ai_text_set', 'goal_set', 'manager_rules_set', 'autopilot_on', 'autopilot_off', 'autopilot_changed'));--> statement-breakpoint
ALTER TABLE "ad_change" ADD CONSTRAINT "ad_change_actor_check" CHECK ("ad_change"."actor" in ('member', 'autopilot') and ("ad_change"."actor" = 'member') = ("ad_change"."requested_by" is not null));--> statement-breakpoint
ALTER TABLE "app_setting" ADD CONSTRAINT "app_setting_name_check" CHECK ("app_setting"."name" in ('system_smtp', 'zernio', 'deployment_id', 'zernio_webhook', 'leads_cursor_zernio', 'leads_cursor_native', 'runware', 'lead_routing', 'lead_alerts', 'slack', 'team_time_zone', 'slack_summary', 'ad_scoring', 'change_notifications', 'publish_pages', 'openrouter', 'ai_text', 'manager_rules', 'manager_autopilot_global'));--> statement-breakpoint
ALTER TABLE "generation_cost" ADD CONSTRAINT "generation_cost_provider_check" CHECK ("generation_cost"."provider" in ('runware', 'openrouter'));--> statement-breakpoint
ALTER TABLE "generation_cost" ADD CONSTRAINT "generation_cost_kind_check" CHECK ("generation_cost"."kind" in ('copy', 'image', 'manager', 'audit', 'builder'));--> statement-breakpoint
-- ad_change stays append-only (constitution IV): who asked for a change, member or autopilot, is frozen like the rest.
CREATE OR REPLACE FUNCTION ad_change_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
  IF (NEW.id, NEW.connection_id, NEW.source, NEW.ad_account_id, NEW.campaign_id, NEW.object_type, NEW.object_id, NEW.object_name, NEW.field, NEW.before, NEW.after, NEW.currency, NEW.requested_by, NEW.actor, NEW.requested_at, NEW.idempotency_key)
    IS DISTINCT FROM (OLD.id, OLD.connection_id, OLD.source, OLD.ad_account_id, OLD.campaign_id, OLD.object_type, OLD.object_id, OLD.object_name, OLD.field, OLD.before, OLD.after, OLD.currency, OLD.requested_by, OLD.actor, OLD.requested_at, OLD.idempotency_key) THEN
    RAISE EXCEPTION 'ad_change keeps what was asked for';
  END IF;
  RETURN NEW;
END;
$$;
