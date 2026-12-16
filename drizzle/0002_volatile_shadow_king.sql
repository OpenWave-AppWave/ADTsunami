CREATE TABLE "ad_account" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"status" integer NOT NULL,
	"disable_reason" integer DEFAULT 0 NOT NULL,
	"currency" text NOT NULL,
	"time_zone" text NOT NULL,
	"amount_spent_minor" bigint,
	"tracked" boolean DEFAULT false NOT NULL,
	"connection_id" uuid,
	"access" text DEFAULT 'ok' NOT NULL,
	"sync_requested_at" timestamp,
	"sync_locked_until" timestamp,
	"sync_lease" uuid,
	"last_attempt_at" timestamp,
	"last_synced_at" timestamp,
	"last_sync_error" text,
	"failures" integer DEFAULT 0 NOT NULL,
	"wait_until" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "ad_account_access_check" CHECK ("ad_account"."access" in ('ok', 'no_access', 'disconnected'))
);
--> statement-breakpoint
CREATE TABLE "ad_account_reach" (
	"ad_account_id" text NOT NULL,
	"connection_id" uuid NOT NULL,
	"seen_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "ad_account_reach_ad_account_id_connection_id_pk" PRIMARY KEY("ad_account_id","connection_id")
);
--> statement-breakpoint
CREATE TABLE "campaign" (
	"id" text PRIMARY KEY NOT NULL,
	"ad_account_id" text NOT NULL,
	"name" text NOT NULL,
	"status" text,
	"objective" text,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "campaign_day" (
	"campaign_id" text NOT NULL,
	"day" date NOT NULL,
	"ad_account_id" text NOT NULL,
	"spend" numeric(20, 6) NOT NULL,
	"impressions" bigint NOT NULL,
	"clicks" bigint NOT NULL,
	"results" numeric(20, 4),
	"result_type" text,
	"fetched_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "campaign_day_campaign_id_day_pk" PRIMARY KEY("campaign_id","day")
);
--> statement-breakpoint
CREATE TABLE "meta_connection" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'ok' NOT NULL,
	"problem" text,
	"label" text NOT NULL,
	"app_id" text,
	"secret" text,
	"secret_last4" text,
	"secret_version" integer DEFAULT 1 NOT NULL,
	"token_expires_at" timestamp,
	"zernio_account_id" text,
	"accounts_listed_at" timestamp,
	"list_locked_until" timestamp,
	"wait_until" timestamp,
	"created_by_id" text,
	"updated_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "meta_connection_kind_check" CHECK ("meta_connection"."kind" in ('native', 'zernio')),
	CONSTRAINT "meta_connection_status_check" CHECK ("meta_connection"."status" in ('ok', 'needs_reconnect'))
);
--> statement-breakpoint
CREATE TABLE "zernio_connect" (
	"state_hash" text PRIMARY KEY NOT NULL,
	"member_id" text NOT NULL,
	"zernio_connection_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"expires_at" timestamp NOT NULL
);
--> statement-breakpoint
ALTER TABLE "account_event" DROP CONSTRAINT "account_event_type_check";--> statement-breakpoint
ALTER TABLE "app_setting" DROP CONSTRAINT "app_setting_name_check";--> statement-breakpoint
ALTER TABLE "ad_account" ADD CONSTRAINT "ad_account_connection_id_meta_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."meta_connection"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_account_reach" ADD CONSTRAINT "ad_account_reach_ad_account_id_ad_account_id_fk" FOREIGN KEY ("ad_account_id") REFERENCES "public"."ad_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_account_reach" ADD CONSTRAINT "ad_account_reach_connection_id_meta_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."meta_connection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign" ADD CONSTRAINT "campaign_ad_account_id_ad_account_id_fk" FOREIGN KEY ("ad_account_id") REFERENCES "public"."ad_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign_day" ADD CONSTRAINT "campaign_day_campaign_id_campaign_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaign"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign_day" ADD CONSTRAINT "campaign_day_ad_account_id_ad_account_id_fk" FOREIGN KEY ("ad_account_id") REFERENCES "public"."ad_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meta_connection" ADD CONSTRAINT "meta_connection_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meta_connection" ADD CONSTRAINT "meta_connection_updated_by_id_user_id_fk" FOREIGN KEY ("updated_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zernio_connect" ADD CONSTRAINT "zernio_connect_member_id_user_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ad_account_connection_idx" ON "ad_account" USING btree ("connection_id");--> statement-breakpoint
CREATE INDEX "ad_account_reach_connection_idx" ON "ad_account_reach" USING btree ("connection_id");--> statement-breakpoint
CREATE INDEX "campaign_account_idx" ON "campaign" USING btree ("ad_account_id");--> statement-breakpoint
CREATE INDEX "campaign_day_account_day_idx" ON "campaign_day" USING btree ("ad_account_id","day");--> statement-breakpoint
CREATE UNIQUE INDEX "meta_connection_one_native_idx" ON "meta_connection" USING btree ("kind") WHERE kind = 'native';--> statement-breakpoint
CREATE UNIQUE INDEX "meta_connection_zernio_account_idx" ON "meta_connection" USING btree ("zernio_account_id") WHERE zernio_account_id is not null;--> statement-breakpoint
ALTER TABLE "account_event" ADD CONSTRAINT "account_event_type_check" CHECK ("account_event"."type" in ('member_created', 'invite_created', 'invite_accepted', 'invite_revoked', 'temporary_password_set', 'member_deactivated', 'member_reactivated', 'password_reset_requested', 'password_reset', 'smtp_saved', 'smtp_removed', 'meta_connection_saved', 'meta_connection_removed', 'meta_connection_broken', 'zernio_key_saved', 'zernio_key_removed'));--> statement-breakpoint
ALTER TABLE "app_setting" ADD CONSTRAINT "app_setting_name_check" CHECK ("app_setting"."name" in ('system_smtp', 'zernio', 'deployment_id'));