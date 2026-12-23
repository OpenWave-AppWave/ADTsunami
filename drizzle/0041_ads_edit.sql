ALTER TABLE "ad_change" DROP CONSTRAINT "ad_change_field_check";--> statement-breakpoint
ALTER TABLE "ad_change" DROP CONSTRAINT "ad_change_value_check";--> statement-breakpoint
ALTER TABLE "ad_change" ADD COLUMN "made" jsonb;--> statement-breakpoint
ALTER TABLE "ad_change" ADD CONSTRAINT "ad_change_field_check" CHECK ("ad_change"."field" in ('status', 'daily_budget', 'lifetime_budget', 'create', 'delete', 'edit', 'copy'));--> statement-breakpoint
ALTER TABLE "ad_change" ADD CONSTRAINT "ad_change_value_check" CHECK (case "ad_change"."field"
        when 'status' then "ad_change"."object_type" in ('campaign', 'adset', 'ad') and "ad_change"."after" in ('active', 'paused')
        when 'create' then "ad_change"."before" = '' and "ad_change"."after" like '{%}'
        when 'delete' then "ad_change"."object_type" in ('campaign', 'adset', 'ad') and "ad_change"."before" in ('active', 'paused') and "ad_change"."after" in ('deleted', 'archived') and "ad_change"."actor" = 'member'
        when 'edit' then "ad_change"."object_type" in ('campaign', 'adset') and "ad_change"."before" like '{%}' and "ad_change"."after" like '{%}' and "ad_change"."currency" is not null and "ad_change"."actor" = 'member'
        when 'copy' then "ad_change"."object_type" in ('campaign', 'adset', 'ad') and "ad_change"."before" like '{%}' and length("ad_change"."after") between 1 and 200 and "ad_change"."actor" = 'member'
        else "ad_change"."object_type" in ('campaign', 'adset') and "ad_change"."after" ~ '^[1-9][0-9]{0,17}$' and "ad_change"."currency" is not null end);--> statement-breakpoint
-- ad_change stays append-only (constitution IV): while a copy is pending only its list of copied objects grows; the
-- outcome is written once and nothing else ever changes.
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
  IF OLD.state = 'pending' AND OLD.field = 'copy' AND to_jsonb(NEW) - 'made' = to_jsonb(OLD) - 'made' AND NEW.made @> coalesce(OLD.made, '{}') THEN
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
