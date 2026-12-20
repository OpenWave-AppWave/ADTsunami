CREATE TABLE "analysis_view" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"query" text NOT NULL,
	"created_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "analysis_view_name_check" CHECK (char_length("analysis_view"."name") between 1 and 60)
);
--> statement-breakpoint
ALTER TABLE "analysis_view" ADD CONSTRAINT "analysis_view_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "analysis_view_name_idx" ON "analysis_view" USING btree (lower("name"));