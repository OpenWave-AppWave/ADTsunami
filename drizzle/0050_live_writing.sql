CREATE TABLE "ad_writing" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"brief_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"state" text DEFAULT 'waiting' NOT NULL,
	"error" text,
	"hint" text,
	"source" text,
	"parts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"version_id" uuid,
	"created_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"beat_at" timestamp,
	"finished_at" timestamp,
	CONSTRAINT "ad_writing_kind_check" CHECK ("ad_writing"."kind" in ('details', 'texts')),
	CONSTRAINT "ad_writing_state_check" CHECK ("ad_writing"."state" in ('waiting', 'writing', 'done', 'failed', 'cancelled') and ("ad_writing"."state" = 'failed') = ("ad_writing"."error" is not null) and ("ad_writing"."state" not in ('waiting', 'writing') or "ad_writing"."finished_at" is null))
);
--> statement-breakpoint
ALTER TABLE "ad_writing" ADD CONSTRAINT "ad_writing_brief_id_ad_brief_id_fk" FOREIGN KEY ("brief_id") REFERENCES "public"."ad_brief"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_writing" ADD CONSTRAINT "ad_writing_version_id_ad_copy_version_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."ad_copy_version"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_writing" ADD CONSTRAINT "ad_writing_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ad_writing_active_idx" ON "ad_writing" USING btree ("brief_id","kind") WHERE state in ('waiting', 'writing');--> statement-breakpoint
CREATE INDEX "ad_writing_brief_idx" ON "ad_writing" USING btree ("brief_id","kind","created_at");--> statement-breakpoint
CREATE INDEX "ad_writing_open_idx" ON "ad_writing" USING btree ("created_at") WHERE finished_at is null;