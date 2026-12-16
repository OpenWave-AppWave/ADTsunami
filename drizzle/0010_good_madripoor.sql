CREATE TABLE "member_preference" (
	"user_id" text PRIMARY KEY NOT NULL,
	"lead_alerts" text DEFAULT 'mine' NOT NULL,
	"digest" text DEFAULT 'weekly' NOT NULL,
	"alerts" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "member_preference_lead_alerts_check" CHECK ("member_preference"."lead_alerts" in ('mine', 'all', 'off')),
	CONSTRAINT "member_preference_digest_check" CHECK ("member_preference"."digest" in ('off', 'daily', 'weekly'))
);
--> statement-breakpoint
ALTER TABLE "account_event" DROP CONSTRAINT "account_event_type_check";--> statement-breakpoint
ALTER TABLE "app_setting" DROP CONSTRAINT "app_setting_name_check";--> statement-breakpoint
ALTER TABLE "lead_event" DROP CONSTRAINT "lead_event_type_check";--> statement-breakpoint
ALTER TABLE "notification" DROP CONSTRAINT "notification_kind_check";--> statement-breakpoint
ALTER TABLE "lead" ADD COLUMN "intake_at" timestamp;--> statement-breakpoint
ALTER TABLE "lead" ADD COLUMN "follow_up_at" timestamp;--> statement-breakpoint
ALTER TABLE "lead" ADD COLUMN "follow_up_notified_at" timestamp;--> statement-breakpoint
ALTER TABLE "lead" ADD COLUMN "sla_alerted_at" timestamp;--> statement-breakpoint
ALTER TABLE "notification" ADD COLUMN "channel" text DEFAULT 'email' NOT NULL;--> statement-breakpoint
ALTER TABLE "notification" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "notification" ADD COLUMN "retry_at" timestamp;--> statement-breakpoint
ALTER TABLE "member_preference" ADD CONSTRAINT "member_preference_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "lead_follow_up_idx" ON "lead" USING btree ("follow_up_at") WHERE follow_up_at is not null;--> statement-breakpoint
ALTER TABLE "account_event" ADD CONSTRAINT "account_event_type_check" CHECK ("account_event"."type" in ('member_created', 'invite_created', 'invite_accepted', 'invite_revoked', 'temporary_password_set', 'member_deactivated', 'member_reactivated', 'password_reset_requested', 'password_reset', 'smtp_saved', 'smtp_removed', 'meta_connection_saved', 'meta_connection_removed', 'meta_connection_broken', 'zernio_key_saved', 'zernio_key_removed', 'zernio_webhook_set_up', 'zernio_webhook_removed', 'zernio_webhook_event', 'ad_account_disabled', 'runware_key_saved', 'runware_budget_set', 'runware_key_removed', 'lead_routing_saved', 'lead_alerts_saved', 'slack_saved', 'slack_removed'));--> statement-breakpoint
ALTER TABLE "app_setting" ADD CONSTRAINT "app_setting_name_check" CHECK ("app_setting"."name" in ('system_smtp', 'zernio', 'deployment_id', 'zernio_webhook', 'leads_cursor_zernio', 'leads_cursor_native', 'runware', 'lead_routing', 'lead_alerts', 'slack'));--> statement-breakpoint
ALTER TABLE "lead_event" ADD CONSTRAINT "lead_event_type_check" CHECK ("lead_event"."type" in ('stage', 'owner', 'crm', 'value', 'note', 'contact', 'erased', 'imported', 'follow_up'));--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_channel_check" CHECK ("notification"."channel" in ('email', 'slack'));--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_kind_check" CHECK ("notification"."kind" in ('connection_broken', 'ad_account_disabled', 'lead_new', 'lead_follow_up', 'lead_sla'));--> statement-breakpoint
-- Leads stored before feature 009 are not routed or alerted again when a poll re-reads them.
UPDATE "lead" SET "intake_at" = "received_at", "sla_alerted_at" = "received_at";
