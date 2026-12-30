CREATE TABLE "mcp_read" (
	"day" date NOT NULL,
	"principal_id" uuid NOT NULL,
	"principal_name" text NOT NULL,
	"member_id" text,
	"tool" text NOT NULL,
	"calls" integer NOT NULL,
	"items" integer NOT NULL,
	"last_at" timestamp NOT NULL,
	CONSTRAINT "mcp_read_day_principal_id_tool_pk" PRIMARY KEY("day","principal_id","tool")
);
--> statement-breakpoint
ALTER TABLE "api_key" ADD COLUMN "widened_at" timestamp;--> statement-breakpoint
ALTER TABLE "oauth_grant" ADD COLUMN "widened_at" timestamp;--> statement-breakpoint
ALTER TABLE "mcp_read" ADD CONSTRAINT "mcp_read_member_id_user_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mcp_read_principal_idx" ON "mcp_read" USING btree ("principal_id","day");--> statement-breakpoint
-- Assistants connected before this release were allowed for less than they read from now on: Integrations says so beside them.
UPDATE "api_key" SET "widened_at" = now() at time zone 'UTC' WHERE "scopes" @> '{mcp}' AND "revoked_at" IS NULL AND ("expires_at" IS NULL OR "expires_at" > now() at time zone 'UTC');--> statement-breakpoint
UPDATE "oauth_grant" SET "widened_at" = now() at time zone 'UTC' WHERE "scopes" @> '{mcp}' AND "revoked_at" IS NULL;
