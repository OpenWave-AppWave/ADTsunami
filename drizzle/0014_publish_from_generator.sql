CREATE TABLE "ad_publish" (
	"id" uuid PRIMARY KEY NOT NULL,
	"brief_id" uuid,
	"copy_version_id" uuid,
	"ad_account_id" text NOT NULL,
	"connection_id" uuid NOT NULL,
	"source" text NOT NULL,
	"plan" jsonb NOT NULL,
	"progress" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"state" text DEFAULT 'running' NOT NULL,
	"error_code" text,
	"running_until" timestamp,
	"created_by_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "ad_publish_state_check" CHECK ("ad_publish"."state" in ('running', 'created', 'failed', 'deleted')),
	CONSTRAINT "ad_publish_source_check" CHECK ("ad_publish"."source" in ('native', 'zernio'))
);
--> statement-breakpoint
ALTER TABLE "ad_change" DROP CONSTRAINT "ad_change_object_type_check";--> statement-breakpoint
ALTER TABLE "ad_change" DROP CONSTRAINT "ad_change_field_check";--> statement-breakpoint
ALTER TABLE "ad_change" DROP CONSTRAINT "ad_change_value_check";--> statement-breakpoint
ALTER TABLE "app_setting" DROP CONSTRAINT "app_setting_name_check";--> statement-breakpoint
ALTER TABLE "ad_change" ALTER COLUMN "campaign_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "ad_publish" ADD CONSTRAINT "ad_publish_brief_id_ad_brief_id_fk" FOREIGN KEY ("brief_id") REFERENCES "public"."ad_brief"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_publish" ADD CONSTRAINT "ad_publish_copy_version_id_ad_copy_version_id_fk" FOREIGN KEY ("copy_version_id") REFERENCES "public"."ad_copy_version"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_publish" ADD CONSTRAINT "ad_publish_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ad_publish_brief_idx" ON "ad_publish" USING btree ("brief_id");--> statement-breakpoint
CREATE INDEX "ad_publish_member_idx" ON "ad_publish" USING btree ("created_by_id","created_at");--> statement-breakpoint
ALTER TABLE "ad_change" ADD CONSTRAINT "ad_change_object_type_check" CHECK ("ad_change"."object_type" in ('campaign', 'adset', 'ad', 'creative', 'form', 'image'));--> statement-breakpoint
ALTER TABLE "ad_change" ADD CONSTRAINT "ad_change_field_check" CHECK ("ad_change"."field" in ('status', 'daily_budget', 'lifetime_budget', 'create', 'delete'));--> statement-breakpoint
ALTER TABLE "ad_change" ADD CONSTRAINT "ad_change_value_check" CHECK (case "ad_change"."field"
        when 'status' then "ad_change"."object_type" in ('campaign', 'adset', 'ad') and "ad_change"."after" in ('active', 'paused')
        when 'create' then "ad_change"."before" = '' and "ad_change"."after" like '{%}'
        when 'delete' then "ad_change"."object_type" in ('campaign', 'adset', 'ad') and "ad_change"."before" = 'paused' and "ad_change"."after" = 'deleted'
        else "ad_change"."object_type" in ('campaign', 'adset') and "ad_change"."after" ~ '^[1-9][0-9]{0,17}$' and "ad_change"."currency" is not null end);--> statement-breakpoint
ALTER TABLE "app_setting" ADD CONSTRAINT "app_setting_name_check" CHECK ("app_setting"."name" in ('system_smtp', 'zernio', 'deployment_id', 'zernio_webhook', 'leads_cursor_zernio', 'leads_cursor_native', 'runware', 'lead_routing', 'lead_alerts', 'slack', 'team_time_zone', 'slack_summary', 'ad_scoring', 'change_notifications', 'publish_pages'));