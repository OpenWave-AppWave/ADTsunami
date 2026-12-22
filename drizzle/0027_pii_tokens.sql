CREATE TABLE "pii_token" (
	"token" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"value_hmac" text NOT NULL,
	"value_enc" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pii_token_ref" (
	"token" text NOT NULL,
	"subject" text NOT NULL,
	CONSTRAINT "pii_token_ref_token_subject_pk" PRIMARY KEY("token","subject")
);
--> statement-breakpoint
ALTER TABLE "pii_token_ref" ADD CONSTRAINT "pii_token_ref_token_pii_token_token_fk" FOREIGN KEY ("token") REFERENCES "public"."pii_token"("token") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "pii_token_value_idx" ON "pii_token" USING btree ("kind","value_hmac");--> statement-breakpoint
CREATE INDEX "pii_token_ref_subject_idx" ON "pii_token_ref" USING btree ("subject");