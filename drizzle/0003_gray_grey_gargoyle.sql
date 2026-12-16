CREATE TABLE "notification" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"subject_id" text NOT NULL,
	"detail" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"sent_at" timestamp,
	CONSTRAINT "notification_kind_check" CHECK ("notification"."kind" in ('connection_broken', 'ad_account_disabled'))
);
--> statement-breakpoint
CREATE TABLE "zernio_delivery" (
	"id" text PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"received_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "account_event" DROP CONSTRAINT "account_event_type_check";--> statement-breakpoint
ALTER TABLE "app_setting" DROP CONSTRAINT "app_setting_name_check";--> statement-breakpoint
ALTER TABLE "ad_account" ADD COLUMN "zernio_sync_problem" text;--> statement-breakpoint
ALTER TABLE "campaign" ADD COLUMN "status" text;--> statement-breakpoint
ALTER TABLE "campaign" ADD COLUMN "status_at" timestamp;--> statement-breakpoint
CREATE INDEX "notification_pending_idx" ON "notification" USING btree ("created_at") WHERE sent_at is null;--> statement-breakpoint
CREATE INDEX "zernio_delivery_received_idx" ON "zernio_delivery" USING btree ("received_at");--> statement-breakpoint
ALTER TABLE "account_event" ADD CONSTRAINT "account_event_type_check" CHECK ("account_event"."type" in ('member_created', 'invite_created', 'invite_accepted', 'invite_revoked', 'temporary_password_set', 'member_deactivated', 'member_reactivated', 'password_reset_requested', 'password_reset', 'smtp_saved', 'smtp_removed', 'meta_connection_saved', 'meta_connection_removed', 'meta_connection_broken', 'zernio_key_saved', 'zernio_key_removed', 'zernio_webhook_set_up', 'zernio_webhook_removed', 'zernio_webhook_event', 'ad_account_disabled'));--> statement-breakpoint
ALTER TABLE "app_setting" ADD CONSTRAINT "app_setting_name_check" CHECK ("app_setting"."name" in ('system_smtp', 'zernio', 'deployment_id', 'zernio_webhook'));--> statement-breakpoint
ALTER TABLE "campaign" ADD CONSTRAINT "campaign_status_check" CHECK ("campaign"."status" in ('active', 'paused', 'in_process', 'with_issues', 'archived', 'deleted'));