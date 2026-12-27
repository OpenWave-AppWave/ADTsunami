CREATE TABLE "campaign_chat_turn" (
	"id" uuid PRIMARY KEY NOT NULL,
	"chat_id" uuid NOT NULL,
	"campaign_id" text NOT NULL,
	"since" date NOT NULL,
	"until" date NOT NULL,
	"question" text NOT NULL,
	"hidden" boolean NOT NULL,
	"locale" text NOT NULL,
	"model" text NOT NULL,
	"state" text DEFAULT 'waiting' NOT NULL,
	"error" text,
	"answer" text DEFAULT '' NOT NULL,
	"actions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"cost_known" boolean DEFAULT false NOT NULL,
	"data_at" timestamp,
	"created_by_id" text,
	"access_ends" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"beat_at" timestamp,
	"finished_at" timestamp,
	CONSTRAINT "campaign_chat_turn_state_check" CHECK ("campaign_chat_turn"."state" in ('waiting', 'writing', 'done', 'failed', 'cancelled') and ("campaign_chat_turn"."state" <> 'failed' or "campaign_chat_turn"."error" is not null) and ("campaign_chat_turn"."state" not in ('waiting', 'writing') or "campaign_chat_turn"."finished_at" is null))
);
--> statement-breakpoint
ALTER TABLE "generation_cost" DROP CONSTRAINT "generation_cost_kind_check";--> statement-breakpoint
ALTER TABLE "campaign_chat_turn" ADD CONSTRAINT "campaign_chat_turn_campaign_id_campaign_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaign"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign_chat_turn" ADD CONSTRAINT "campaign_chat_turn_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "campaign_chat_turn_active_idx" ON "campaign_chat_turn" USING btree ("chat_id") WHERE state in ('waiting', 'writing');--> statement-breakpoint
CREATE INDEX "campaign_chat_turn_chat_idx" ON "campaign_chat_turn" USING btree ("chat_id","created_at");--> statement-breakpoint
CREATE INDEX "campaign_chat_turn_campaign_idx" ON "campaign_chat_turn" USING btree ("campaign_id","created_at");--> statement-breakpoint
CREATE INDEX "campaign_chat_turn_open_idx" ON "campaign_chat_turn" USING btree ("created_at") WHERE finished_at is null;--> statement-breakpoint
ALTER TABLE "generation_cost" ADD CONSTRAINT "generation_cost_kind_check" CHECK ("generation_cost"."kind" in ('copy', 'image', 'manager', 'audit', 'builder', 'form', 'report', 'idea', 'chat'));