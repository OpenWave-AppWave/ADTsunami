CREATE TABLE "api_key" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"scopes" text[] NOT NULL,
	"hash" text NOT NULL,
	"last4" text NOT NULL,
	"created_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"expires_at" timestamp,
	"last_used_at" timestamp,
	"revoked_at" timestamp,
	CONSTRAINT "api_key_hash_unique" UNIQUE("hash")
);
--> statement-breakpoint
CREATE TABLE "ocean_inbox" (
	"source_id" uuid NOT NULL,
	"event_id" text NOT NULL,
	"type" text NOT NULL,
	"request_hash" text NOT NULL,
	"status" integer NOT NULL,
	"result" jsonb,
	"received_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "ocean_inbox_source_id_event_id_pk" PRIMARY KEY("source_id","event_id")
);
--> statement-breakpoint
ALTER TABLE "account_event" DROP CONSTRAINT "account_event_type_check";--> statement-breakpoint
ALTER TABLE "api_key" ADD CONSTRAINT "api_key_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ocean_inbox_received_idx" ON "ocean_inbox" USING btree ("received_at");--> statement-breakpoint
ALTER TABLE "account_event" ADD CONSTRAINT "account_event_type_check" CHECK ("account_event"."type" in ('member_created', 'invite_created', 'invite_accepted', 'invite_revoked', 'temporary_password_set', 'member_deactivated', 'api_key_created', 'api_key_revoked', 'member_reactivated', 'password_reset_requested', 'password_reset', 'smtp_saved', 'smtp_removed', 'meta_connection_saved', 'meta_connection_removed', 'ad_account_removed', 'ad_account_restored', 'meta_connection_broken', 'zernio_key_saved', 'zernio_key_removed', 'zernio_webhook_set_up', 'zernio_webhook_removed', 'zernio_webhook_event', 'ad_account_disabled', 'runware_key_saved', 'runware_budget_set', 'runware_key_removed', 'lead_routing_saved', 'lead_alerts_saved', 'slack_saved', 'slack_removed', 'alert_rule_created', 'alert_rule_updated', 'alert_rule_deleted', 'team_reports_saved', 'ad_scoring_saved', 'ad_change_applied', 'ad_change_failed', 'change_notifications_saved', 'password_changed', 'openrouter_key_saved', 'openrouter_key_removed', 'openrouter_models_set', 'openrouter_budget_set', 'ai_text_set', 'goal_set', 'manager_rules_set', 'autopilot_on', 'autopilot_off', 'autopilot_changed', 'offer_saved', 'offer_audited', 'build_published'));