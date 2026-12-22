ALTER TABLE "lead" ADD COLUMN "updated_at" timestamp DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "lead_event" ADD COLUMN "origin_kind" text;--> statement-breakpoint
ALTER TABLE "lead_event" ADD COLUMN "origin_id" uuid;--> statement-breakpoint
ALTER TABLE "lead_event" ADD COLUMN "origin_name" text;--> statement-breakpoint
ALTER TABLE "lead_event" ADD CONSTRAINT "lead_event_origin_check" CHECK (num_nulls("lead_event"."origin_kind", "lead_event"."origin_id", "lead_event"."origin_name") = 3 or (num_nulls("lead_event"."origin_kind", "lead_event"."origin_id", "lead_event"."origin_name") = 0 and "lead_event"."origin_kind" in ('api_key', 'connection', 'mcp') and "lead_event"."actor_id" is null));--> statement-breakpoint
UPDATE "lead" l SET "updated_at" = greatest(l."received_at", (SELECT max(e."created_at") FROM "lead_event" e WHERE e."lead_id" = l."id"));
--> statement-breakpoint
-- `updated_at` moves with every change of a lead, whichever code makes it. Left out: marks of what the worker already did
-- and which connection reads the lead, so a repeated import or a sent reminder is not a change.
CREATE FUNCTION lead_touch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER lead_touch
  BEFORE UPDATE ON "lead"
  FOR EACH ROW
  WHEN (
    to_jsonb(OLD) - '{updated_at,intake_at,follow_up_notified_at,sla_alerted_at,meeting_reminded_at,connection_id}'::text[]
    IS DISTINCT FROM
    to_jsonb(NEW) - '{updated_at,intake_at,follow_up_notified_at,sla_alerted_at,meeting_reminded_at,connection_id}'::text[]
  )
  EXECUTE FUNCTION lead_touch();
