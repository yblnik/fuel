CREATE TABLE "test_oauth_clients" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"auth_method" text NOT NULL,
	"secret_hash" text,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "test_oauth_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" uuid NOT NULL,
	"redirect_uri" text NOT NULL,
	"state" text,
	"challenge" text NOT NULL,
	"browser_hash" text NOT NULL,
	"approved" boolean DEFAULT false NOT NULL,
	"code_hash" text,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "test_oauth_requests_code_hash_unique" UNIQUE("code_hash")
);
--> statement-breakpoint
CREATE TABLE "test_oauth_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" uuid NOT NULL,
	"access_hash" text NOT NULL,
	"refresh_hash" text NOT NULL,
	"access_expires_at" timestamp with time zone NOT NULL,
	"refresh_expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "test_oauth_tokens_access_hash_unique" UNIQUE("access_hash"),
	CONSTRAINT "test_oauth_tokens_refresh_hash_unique" UNIQUE("refresh_hash")
);
--> statement-breakpoint
ALTER TABLE "test_oauth_requests" ADD CONSTRAINT "test_oauth_requests_client_id_test_oauth_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."test_oauth_clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_oauth_tokens" ADD CONSTRAINT "test_oauth_tokens_client_id_test_oauth_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."test_oauth_clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "test_oauth_client_expiry" ON "test_oauth_clients" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "test_oauth_request_expiry" ON "test_oauth_requests" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "test_oauth_refresh_expiry" ON "test_oauth_tokens" USING btree ("refresh_expires_at");