CREATE TABLE "ad" (
	"id" text PRIMARY KEY NOT NULL,
	"ad_account_id" text,
	"campaign_id" text,
	"adset_id" text,
	"name" text,
	"adset_name" text,
	"campaign_name" text,
	"creative_id" text,
	"thumbnail" "bytea",
	"thumbnail_type" text,
	"thumbnail_url" text,
	"thumbnail_fetched_at" timestamp,
	"fetched_at" timestamp,
	"failures" integer DEFAULT 0 NOT NULL,
	"retry_at" timestamp,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lead" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"meta_lead_id" text NOT NULL,
	"source" text NOT NULL,
	"connection_id" uuid,
	"page_id" text,
	"form_id" text,
	"form_name" text,
	"ad_id" text,
	"adset_id" text,
	"campaign_id" text,
	"ad_account_id" text,
	"organic" boolean DEFAULT false NOT NULL,
	"platform" text,
	"created_time" timestamp NOT NULL,
	"received_at" timestamp DEFAULT now() NOT NULL,
	"full_name" text,
	"email" text,
	"phone" text,
	"answers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"consents" jsonb,
	"content_missing" boolean DEFAULT false NOT NULL,
	"stage" text DEFAULT 'new' NOT NULL,
	"stage_at" timestamp,
	"in_crm" boolean DEFAULT false NOT NULL,
	"in_crm_at" timestamp,
	"crm_ref" text,
	"owner_id" text,
	"value" numeric(20, 2),
	"currency" text,
	"first_contact_at" timestamp,
	"qualified_at" timestamp,
	"won_at" timestamp,
	"closed_at" timestamp,
	"erased_at" timestamp,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "lead_meta_lead_id_unique" UNIQUE("meta_lead_id"),
	CONSTRAINT "lead_stage_check" CHECK ("lead"."stage" in ('new', 'contacted', 'qualified', 'won', 'unreachable', 'disqualified', 'lost')),
	CONSTRAINT "lead_source_check" CHECK ("lead"."source" in ('zernio', 'native'))
);
--> statement-breakpoint
CREATE TABLE "lead_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lead_id" uuid NOT NULL,
	"type" text NOT NULL,
	"actor_id" text,
	"from_value" text,
	"to_value" text,
	"contact_kind" text,
	"body" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "lead_event_type_check" CHECK ("lead_event"."type" in ('stage', 'owner', 'crm', 'value', 'note', 'contact', 'erased', 'imported')),
	CONSTRAINT "lead_event_contact_kind_check" CHECK ("lead_event"."contact_kind" is null or "lead_event"."contact_kind" in ('call', 'email', 'message', 'meeting'))
);
--> statement-breakpoint
ALTER TABLE "app_setting" DROP CONSTRAINT "app_setting_name_check";--> statement-breakpoint
ALTER TABLE "meta_connection" ADD COLUMN "lead_scopes_ok" boolean;--> statement-breakpoint
ALTER TABLE "meta_connection" ADD COLUMN "lead_pages" jsonb;--> statement-breakpoint
ALTER TABLE "lead" ADD CONSTRAINT "lead_connection_id_meta_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."meta_connection"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead" ADD CONSTRAINT "lead_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_event" ADD CONSTRAINT "lead_event_lead_id_lead_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."lead"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_event" ADD CONSTRAINT "lead_event_actor_id_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ad_pending_idx" ON "ad" USING btree ("retry_at") WHERE fetched_at is null;--> statement-breakpoint
CREATE INDEX "lead_created_idx" ON "lead" USING btree ("created_time" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "lead_stage_idx" ON "lead" USING btree ("stage");--> statement-breakpoint
CREATE INDEX "lead_owner_idx" ON "lead" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "lead_campaign_idx" ON "lead" USING btree ("campaign_id");--> statement-breakpoint
CREATE INDEX "lead_ad_account_idx" ON "lead" USING btree ("ad_account_id");--> statement-breakpoint
CREATE INDEX "lead_ad_idx" ON "lead" USING btree ("ad_id");--> statement-breakpoint
CREATE INDEX "lead_event_lead_idx" ON "lead_event" USING btree ("lead_id","created_at");--> statement-breakpoint
ALTER TABLE "app_setting" ADD CONSTRAINT "app_setting_name_check" CHECK ("app_setting"."name" in ('system_smtp', 'zernio', 'deployment_id', 'zernio_webhook', 'leads_cursor_zernio', 'leads_cursor_native'));