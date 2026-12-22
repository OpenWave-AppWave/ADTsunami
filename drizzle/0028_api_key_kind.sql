-- A key for assistants keeps only what it may have; it stays a key for assistants, never becomes one that shows people's data.
UPDATE "api_key" SET "scopes" = CASE WHEN "scopes" @> '{write}' THEN '{mcp,write}'::text[] ELSE '{mcp}'::text[] END WHERE "scopes" @> '{mcp}';--> statement-breakpoint
ALTER TABLE "api_key" ADD CONSTRAINT "api_key_kind" CHECK (("api_key"."scopes" @> '{mcp}' and "api_key"."scopes" <@ '{mcp,write}') or ("api_key"."scopes" @> '{read}' and "api_key"."scopes" <@ '{read,pii:read,write}'));
