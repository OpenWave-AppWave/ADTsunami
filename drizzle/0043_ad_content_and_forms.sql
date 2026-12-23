ALTER TABLE "ad_change" DROP CONSTRAINT "ad_change_value_check";--> statement-breakpoint
ALTER TABLE "generation_cost" DROP CONSTRAINT "generation_cost_kind_check";--> statement-breakpoint
ALTER TABLE "ad_image" ALTER COLUMN "brief_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "ad_image" ALTER COLUMN "copy_version_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "ad_image" ALTER COLUMN "ad_index" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "ad_change" ADD CONSTRAINT "ad_change_value_check" CHECK (case "ad_change"."field"
        when 'status' then "ad_change"."object_type" in ('campaign', 'adset', 'ad') and "ad_change"."after" in ('active', 'paused')
        when 'create' then "ad_change"."before" = '' and "ad_change"."after" like '{%}' and "ad_change"."actor" = 'member'
        when 'delete' then (("ad_change"."object_type" in ('campaign', 'adset', 'ad') and "ad_change"."before" in ('active', 'paused') and "ad_change"."after" in ('deleted', 'archived')) or ("ad_change"."object_type" = 'form' and "ad_change"."before" like '{%}' and "ad_change"."after" = 'archived')) and "ad_change"."actor" = 'member'
        when 'edit' then "ad_change"."object_type" in ('campaign', 'adset', 'ad') and "ad_change"."before" like '{%}' and "ad_change"."after" like '{%}' and "ad_change"."currency" is not null and "ad_change"."actor" = 'member'
        when 'copy' then "ad_change"."object_type" in ('campaign', 'adset', 'ad') and "ad_change"."before" like '{%}' and length("ad_change"."after") between 1 and 200 and "ad_change"."actor" = 'member'
        else "ad_change"."object_type" in ('campaign', 'adset') and "ad_change"."after" ~ '^[1-9][0-9]{0,17}$' and "ad_change"."currency" is not null end);--> statement-breakpoint
ALTER TABLE "ad_image" ADD CONSTRAINT "ad_image_place_check" CHECK (num_nulls("ad_image"."brief_id", "ad_image"."copy_version_id", "ad_image"."ad_index") = 0 or ("ad_image"."model" = 'upload' and num_nonnulls("ad_image"."brief_id", "ad_image"."copy_version_id", "ad_image"."ad_index") = 0));--> statement-breakpoint
ALTER TABLE "generation_cost" ADD CONSTRAINT "generation_cost_kind_check" CHECK ("generation_cost"."kind" in ('copy', 'image', 'manager', 'audit', 'builder', 'form'));--> statement-breakpoint
-- ad_change stays append-only (constitution IV): while a copy or an ad's edit is pending only its list of made objects
-- grows; the outcome is written once and nothing else ever changes.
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
  IF OLD.state = 'pending' AND (OLD.field = 'copy' OR (OLD.field = 'edit' AND OLD.object_type = 'ad')) AND to_jsonb(NEW) - 'made' = to_jsonb(OLD) - 'made' AND NEW.made @> coalesce(OLD.made, '{}') THEN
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
