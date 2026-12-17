CREATE TABLE "change_preview" (
	"key" uuid NOT NULL,
	"field" text NOT NULL,
	"member_id" text NOT NULL,
	"object_type" text NOT NULL,
	"object_id" text NOT NULL,
	"value" text,
	"name" text,
	"expires_at" timestamp NOT NULL,
	CONSTRAINT "change_preview_key_field_pk" PRIMARY KEY("key","field")
);
--> statement-breakpoint
ALTER TABLE "change_preview" ADD CONSTRAINT "change_preview_member_id_user_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "change_preview_expires_idx" ON "change_preview" USING btree ("expires_at");