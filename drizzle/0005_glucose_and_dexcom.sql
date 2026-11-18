CREATE TYPE "public"."dexcom_region" AS ENUM('sandbox', 'us', 'eu', 'jp');--> statement-breakpoint
CREATE TYPE "public"."glucose_source" AS ENUM('dexcom_api', 'clarity_csv', 'dexcom_sandbox');--> statement-breakpoint
CREATE TABLE "dexcom_connections" (
	"region" "dexcom_region" PRIMARY KEY NOT NULL,
	"credential" text NOT NULL,
	"subject_hash" text,
	"last_sync_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "glucose_readings" (
	"ts" timestamp with time zone NOT NULL,
	"source" "glucose_source" NOT NULL,
	"mgdl" integer NOT NULL,
	"trend" text,
	"trend_rate" numeric,
	CONSTRAINT "glucose_readings_ts_source_pk" PRIMARY KEY("ts","source"),
	CONSTRAINT "glucose_positive" CHECK ("glucose_readings"."mgdl" > 0)
);
--> statement-breakpoint
ALTER TABLE "workout_sessions" ADD COLUMN "started_at" timestamp with time zone;