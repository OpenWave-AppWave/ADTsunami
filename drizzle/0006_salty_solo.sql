CREATE TABLE "ad_brief" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"brief" jsonb NOT NULL,
	"reference_ad_id" text,
	"reference_image" "bytea",
	"reference_type" text,
	"reference_copy" text,
	"created_by_id" text,
	"updated_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ad_copy_version" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"brief_id" uuid NOT NULL,
	"n" integer NOT NULL,
	"content" jsonb NOT NULL,
	"flags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"edited" boolean DEFAULT false NOT NULL,
	"model" text NOT NULL,
	"cost" numeric(12, 6) DEFAULT '0' NOT NULL,
	"created_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ad_image" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"brief_id" uuid NOT NULL,
	"copy_version_id" uuid NOT NULL,
	"ad_index" integer NOT NULL,
	"model" text NOT NULL,
	"format" text NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"prompt" text NOT NULL,
	"task_uuid" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"image" "bytea",
	"image_type" text,
	"seed" bigint,
	"cost" numeric(12, 6) DEFAULT '0' NOT NULL,
	"error" text,
	"created_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"checked_at" timestamp,
	"done_at" timestamp,
	CONSTRAINT "ad_image_task_uuid_unique" UNIQUE("task_uuid"),
	CONSTRAINT "ad_image_status_check" CHECK ("ad_image"."status" in ('pending', 'done', 'refused', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "account_event" DROP CONSTRAINT "account_event_type_check";--> statement-breakpoint
ALTER TABLE "app_setting" DROP CONSTRAINT "app_setting_name_check";--> statement-breakpoint
ALTER TABLE "ad_brief" ADD CONSTRAINT "ad_brief_reference_ad_id_ad_id_fk" FOREIGN KEY ("reference_ad_id") REFERENCES "public"."ad"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_brief" ADD CONSTRAINT "ad_brief_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_brief" ADD CONSTRAINT "ad_brief_updated_by_id_user_id_fk" FOREIGN KEY ("updated_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_copy_version" ADD CONSTRAINT "ad_copy_version_brief_id_ad_brief_id_fk" FOREIGN KEY ("brief_id") REFERENCES "public"."ad_brief"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_copy_version" ADD CONSTRAINT "ad_copy_version_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_image" ADD CONSTRAINT "ad_image_brief_id_ad_brief_id_fk" FOREIGN KEY ("brief_id") REFERENCES "public"."ad_brief"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_image" ADD CONSTRAINT "ad_image_copy_version_id_ad_copy_version_id_fk" FOREIGN KEY ("copy_version_id") REFERENCES "public"."ad_copy_version"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_image" ADD CONSTRAINT "ad_image_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ad_copy_version_brief_n_idx" ON "ad_copy_version" USING btree ("brief_id","n");--> statement-breakpoint
CREATE INDEX "ad_copy_version_created_idx" ON "ad_copy_version" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "ad_image_version_idx" ON "ad_image" USING btree ("copy_version_id");--> statement-breakpoint
CREATE INDEX "ad_image_pending_idx" ON "ad_image" USING btree ("created_at") WHERE status = 'pending';--> statement-breakpoint
CREATE INDEX "ad_image_member_created_idx" ON "ad_image" USING btree ("created_by_id","created_at");--> statement-breakpoint
ALTER TABLE "account_event" ADD CONSTRAINT "account_event_type_check" CHECK ("account_event"."type" in ('member_created', 'invite_created', 'invite_accepted', 'invite_revoked', 'temporary_password_set', 'member_deactivated', 'member_reactivated', 'password_reset_requested', 'password_reset', 'smtp_saved', 'smtp_removed', 'meta_connection_saved', 'meta_connection_removed', 'meta_connection_broken', 'zernio_key_saved', 'zernio_key_removed', 'zernio_webhook_set_up', 'zernio_webhook_removed', 'zernio_webhook_event', 'ad_account_disabled', 'runware_key_saved', 'runware_key_removed'));--> statement-breakpoint
ALTER TABLE "app_setting" ADD CONSTRAINT "app_setting_name_check" CHECK ("app_setting"."name" in ('system_smtp', 'zernio', 'deployment_id', 'zernio_webhook', 'leads_cursor_zernio', 'leads_cursor_native', 'runware'));