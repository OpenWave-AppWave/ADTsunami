CREATE TABLE "ad_video" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"brief_id" uuid,
	"status" text DEFAULT 'uploading' NOT NULL,
	"error" text,
	"size_bytes" bigint NOT NULL,
	"duration_ms" integer,
	"libraries" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "ad_video_status_check" CHECK ("ad_video"."status" in ('uploading', 'checking', 'ready', 'refused') and ("ad_video"."status" = 'refused') = ("ad_video"."error" is not null))
);
--> statement-breakpoint
ALTER TABLE "ad_change" DROP CONSTRAINT "ad_change_object_type_check";--> statement-breakpoint
ALTER TABLE "ad_image" DROP CONSTRAINT "ad_image_place_check";--> statement-breakpoint
ALTER TABLE "ad_image" ADD COLUMN "video_id" uuid;--> statement-breakpoint
ALTER TABLE "ad_video" ADD CONSTRAINT "ad_video_brief_id_ad_brief_id_fk" FOREIGN KEY ("brief_id") REFERENCES "public"."ad_brief"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_video" ADD CONSTRAINT "ad_video_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ad_video_brief_idx" ON "ad_video" USING btree ("brief_id");--> statement-breakpoint
ALTER TABLE "ad_image" ADD CONSTRAINT "ad_image_video_id_ad_video_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."ad_video"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_image" ADD CONSTRAINT "ad_image_video_id_unique" UNIQUE("video_id");--> statement-breakpoint
ALTER TABLE "ad_change" ADD CONSTRAINT "ad_change_object_type_check" CHECK ("ad_change"."object_type" in ('campaign', 'adset', 'ad', 'creative', 'form', 'image', 'video'));--> statement-breakpoint
ALTER TABLE "ad_image" ADD CONSTRAINT "ad_image_place_check" CHECK ((num_nulls("ad_image"."brief_id", "ad_image"."copy_version_id", "ad_image"."ad_index") = 0 and "ad_image"."video_id" is null) or ("ad_image"."model" = 'upload' and num_nonnulls("ad_image"."brief_id", "ad_image"."copy_version_id", "ad_image"."ad_index") = 0));--> statement-breakpoint
-- ad_change stays append-only (constitution IV): while a copy, an ad's edit or a video on its way to an ad account is
-- pending only its list of made objects grows; the outcome is written once and nothing else ever changes.
CREATE OR REPLACE FUNCTION ad_change_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'pending' OR NEW.applied_at IS NOT NULL OR NEW.error_code IS NOT NULL OR NEW.read_back IS NOT NULL OR NEW.made IS NOT NULL THEN
      RAISE EXCEPTION 'ad_change starts pending';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'ad_change is append-only';
  END IF;
  IF OLD.state = 'pending' AND (OLD.field = 'copy' OR (OLD.field = 'edit' AND OLD.object_type = 'ad') OR (OLD.field = 'create' AND OLD.object_type = 'video')) AND to_jsonb(NEW) - 'made' = to_jsonb(OLD) - 'made' AND NEW.made @> coalesce(OLD.made, '{}') THEN
    RETURN NEW;
  END IF;
  IF OLD.state <> 'pending' OR NEW.state NOT IN ('applied', 'failed') THEN
    RAISE EXCEPTION 'ad_change moves once, from pending to applied or failed';
  END IF;
  IF to_jsonb(NEW) - '{state,applied_at,error_code,read_back}'::text[] <> to_jsonb(OLD) - '{state,applied_at,error_code,read_back}'::text[] THEN
    RAISE EXCEPTION 'ad_change keeps what was asked for';
  END IF;
  RETURN NEW;
END;
$$;
