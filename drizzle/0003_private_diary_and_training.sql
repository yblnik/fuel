CREATE TYPE "public"."exercise_equipment" AS ENUM('machine', 'cable', 'dumbbell', 'barbell', 'bodyweight');--> statement-breakpoint
CREATE TYPE "public"."workout_code" AS ENUM('A', 'B');--> statement-breakpoint
CREATE TYPE "public"."workout_status" AS ENUM('planned', 'done', 'skipped');--> statement-breakpoint
CREATE TABLE "body_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_client" "client" NOT NULL,
	"date" date NOT NULL,
	"note" text,
	CONSTRAINT "body_notes_date_unique" UNIQUE("date")
);
--> statement-breakpoint
CREATE TABLE "exercises" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_client" "client" NOT NULL,
	"name" text NOT NULL,
	"equipment" "exercise_equipment",
	"notes" text,
	"aliases" text[] DEFAULT '{}' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "owner_sessions" (
	"key_hash" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rotation_state" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_client" "client" NOT NULL,
	"singleton" boolean DEFAULT true NOT NULL,
	"next" "workout_code" NOT NULL,
	CONSTRAINT "rotation_state_singleton_unique" UNIQUE("singleton"),
	CONSTRAINT "rotation_singleton" CHECK ("rotation_state"."singleton")
);
--> statement-breakpoint
CREATE TABLE "set_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_client" "client" NOT NULL,
	"session_id" uuid NOT NULL,
	"exercise_id" uuid NOT NULL,
	"set_no" integer NOT NULL,
	"weight_kg" numeric,
	"reps" integer,
	"seconds" integer,
	"rpe" numeric,
	"note" text
);
--> statement-breakpoint
CREATE TABLE "workout_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_client" "client" NOT NULL,
	"date" date NOT NULL,
	"template_id" uuid NOT NULL,
	"status" "workout_status" NOT NULL,
	"notes" text
);
--> statement-breakpoint
CREATE TABLE "workout_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_client" "client" NOT NULL,
	"code" "workout_code" NOT NULL,
	"version" integer NOT NULL,
	"exercises" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "food_entries" DROP CONSTRAINT "food_entry_macro_ranges";--> statement-breakpoint
ALTER TABLE "food_entries" ALTER COLUMN "kcal_min" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "food_entries" ALTER COLUMN "kcal_max" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "food_entries" ALTER COLUMN "protein_min" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "food_entries" ALTER COLUMN "protein_max" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "food_entries" ALTER COLUMN "carbs_min" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "food_entries" ALTER COLUMN "carbs_max" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "food_entries" ALTER COLUMN "fat_min" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "food_entries" ALTER COLUMN "fat_max" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "foods" ALTER COLUMN "kcal" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "foods" ALTER COLUMN "protein" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "foods" ALTER COLUMN "carbs" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "foods" ALTER COLUMN "fat" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "recipes" ADD COLUMN "draft" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "set_logs" ADD CONSTRAINT "set_logs_session_id_workout_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."workout_sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "set_logs" ADD CONSTRAINT "set_logs_exercise_id_exercises_id_fk" FOREIGN KEY ("exercise_id") REFERENCES "public"."exercises"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workout_sessions" ADD CONSTRAINT "workout_sessions_template_id_workout_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."workout_templates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "exercise_unique_name" ON "exercises" USING btree (lower("name"));--> statement-breakpoint
CREATE INDEX "owner_session_expiry" ON "owner_sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "workout_exercise_set_number" ON "set_logs" USING btree ("session_id","exercise_id","set_no");--> statement-breakpoint
CREATE INDEX "workout_session_date" ON "workout_sessions" USING btree ("date");--> statement-breakpoint
CREATE UNIQUE INDEX "workout_template_version" ON "workout_templates" USING btree ("code","version");--> statement-breakpoint
ALTER TABLE "food_entries" ADD CONSTRAINT "food_entry_macro_ranges" CHECK (
    ("food_entries"."kcal_min" is null) = ("food_entries"."kcal_max" is null)
    and ("food_entries"."protein_min" is null) = ("food_entries"."protein_max" is null)
    and ("food_entries"."carbs_min" is null) = ("food_entries"."carbs_max" is null)
    and ("food_entries"."fat_min" is null) = ("food_entries"."fat_max" is null)
    and 0 <= "food_entries"."kcal_min" and "food_entries"."kcal_min" <= "food_entries"."kcal_max"
    and 0 <= "food_entries"."protein_min" and "food_entries"."protein_min" <= "food_entries"."protein_max"
    and 0 <= "food_entries"."carbs_min" and "food_entries"."carbs_min" <= "food_entries"."carbs_max"
    and 0 <= "food_entries"."fat_min" and "food_entries"."fat_min" <= "food_entries"."fat_max");