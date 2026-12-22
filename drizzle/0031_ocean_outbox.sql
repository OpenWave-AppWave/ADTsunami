CREATE TABLE "external_ref" (
	"connection_id" uuid NOT NULL,
	"remote_type" text NOT NULL,
	"remote_id" text NOT NULL,
	"local_type" text NOT NULL,
	"local_id" uuid NOT NULL,
	"url" text,
	"status" jsonb,
	"status_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"erased_at" timestamp,
	CONSTRAINT "external_ref_connection_id_remote_type_remote_id_pk" PRIMARY KEY("connection_id","remote_type","remote_id")
);
--> statement-breakpoint
CREATE TABLE "ocean_outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"connection_id" uuid NOT NULL,
	"type" text NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"origin" text DEFAULT 'adtsunami' NOT NULL,
	"actor_id" text,
	"occurred_at" timestamp DEFAULT now() NOT NULL,
	"not_before" timestamp,
	"state" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp DEFAULT now() NOT NULL,
	"lease_until" timestamp,
	"lease_token" uuid,
	"error_code" text,
	"result" jsonb,
	"finished_at" timestamp
);
--> statement-breakpoint
ALTER TABLE "lead_event" DROP CONSTRAINT "lead_event_type_check";--> statement-breakpoint
ALTER TABLE "external_ref" ADD CONSTRAINT "external_ref_connection_id_app_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."app_connection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ocean_outbox" ADD CONSTRAINT "ocean_outbox_connection_id_app_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."app_connection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ocean_outbox" ADD CONSTRAINT "ocean_outbox_actor_id_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "external_ref_local_idx" ON "external_ref" USING btree ("local_id");--> statement-breakpoint
CREATE INDEX "ocean_outbox_due_idx" ON "ocean_outbox" USING btree ("next_attempt_at") WHERE "ocean_outbox"."state" = 'pending';--> statement-breakpoint
CREATE INDEX "ocean_outbox_subject_idx" ON "ocean_outbox" USING btree ("subject_id","type");--> statement-breakpoint
ALTER TABLE "lead_event" ADD CONSTRAINT "lead_event_type_check" CHECK ("lead_event"."type" in ('stage', 'owner', 'crm', 'value', 'note', 'contact', 'erased', 'imported', 'follow_up', 'meeting', 'recording', 'sent'));