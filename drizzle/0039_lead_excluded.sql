ALTER TABLE "lead_event" DROP CONSTRAINT "lead_event_type_check";--> statement-breakpoint
ALTER TABLE "lead" ADD COLUMN "excluded_at" timestamp;--> statement-breakpoint
ALTER TABLE "lead_event" ADD CONSTRAINT "lead_event_type_check" CHECK ("lead_event"."type" in ('stage', 'owner', 'crm', 'value', 'note', 'contact', 'erased', 'imported', 'follow_up', 'meeting', 'recording', 'sent', 'counted'));