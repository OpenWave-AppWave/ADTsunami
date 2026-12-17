ALTER TABLE "alert_rule" DROP CONSTRAINT "alert_rule_kind_check";--> statement-breakpoint
ALTER TABLE "lead" DROP CONSTRAINT "lead_stage_check";--> statement-breakpoint
ALTER TABLE "lead_event" DROP CONSTRAINT "lead_event_type_check";--> statement-breakpoint
ALTER TABLE "notification" DROP CONSTRAINT "notification_kind_check";--> statement-breakpoint
ALTER TABLE "lead" ADD COLUMN "meeting_at" timestamp;--> statement-breakpoint
ALTER TABLE "lead" ADD COLUMN "meeting_booked_at" timestamp;--> statement-breakpoint
ALTER TABLE "lead" ADD COLUMN "meeting_reminded_at" timestamp;--> statement-breakpoint
ALTER TABLE "lead" ADD COLUMN "no_show_at" timestamp;--> statement-breakpoint
CREATE INDEX "lead_meeting_idx" ON "lead" USING btree ("meeting_at") WHERE meeting_at is not null;--> statement-breakpoint
ALTER TABLE "alert_rule" ADD CONSTRAINT "alert_rule_kind_check" CHECK ("alert_rule"."kind" in ('cpl_above', 'spend_no_leads', 'frequency_above', 'budget_ending', 'cost_per_qualified_above', 'cost_per_meeting_above'));--> statement-breakpoint
ALTER TABLE "lead" ADD CONSTRAINT "lead_stage_check" CHECK ("lead"."stage" in ('new', 'contacted', 'meeting_booked', 'qualified', 'won', 'no_show', 'unreachable', 'disqualified', 'lost'));--> statement-breakpoint
ALTER TABLE "lead_event" ADD CONSTRAINT "lead_event_type_check" CHECK ("lead_event"."type" in ('stage', 'owner', 'crm', 'value', 'note', 'contact', 'erased', 'imported', 'follow_up', 'meeting'));--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_kind_check" CHECK ("notification"."kind" in ('connection_broken', 'ad_account_disabled', 'lead_new', 'lead_follow_up', 'lead_sla', 'lead_meeting', 'alert_opened', 'ad_change'));