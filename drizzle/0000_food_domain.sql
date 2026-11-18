CREATE TYPE "public"."weight_basis" AS ENUM('raw', 'dry', 'cooked', 'drained', 'as_sold');--> statement-breakpoint
CREATE TYPE "public"."client" AS ENUM('chatgpt', 'chatgpt-gpt', 'claude', 'pwa', 'import');--> statement-breakpoint
CREATE TYPE "public"."food_confidence" AS ENUM('label_weighed', 'label_estimated_portion', 'photo_estimate', 'guess');--> statement-breakpoint
CREATE TYPE "public"."meal_slot" AS ENUM('breakfast', 'school_1', 'school_2', 'lunch', 'snack', 'dinner', 'dessert', 'other');--> statement-breakpoint
CREATE TYPE "public"."food_source" AS ENUM('label', 'label_comparable', 'estimate');--> statement-breakpoint
CREATE TYPE "public"."food_entry_status" AS ENUM('planned', 'pending', 'eaten', 'skipped', 'partially_eaten');--> statement-breakpoint
CREATE TABLE "events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_client" "client" NOT NULL,
	"tool" text NOT NULL,
	"input" jsonb NOT NULL,
	"result_ids" uuid[] NOT NULL,
	"idempotency_key" text,
	"request_hash" text,
	"duplicate_warnings" jsonb
);
--> statement-breakpoint
CREATE TABLE "food_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_client" "client" NOT NULL,
	"date" date NOT NULL,
	"eaten_at" timestamp with time zone,
	"slot" "meal_slot" NOT NULL,
	"food_id" uuid,
	"recipe_id" uuid,
	"free_text" text,
	"grams" numeric,
	"portion_fraction" numeric,
	"portion_grams" numeric,
	"effective_grams" numeric,
	"basis" "weight_basis",
	"kcal_min" numeric NOT NULL,
	"kcal_max" numeric NOT NULL,
	"protein_min" numeric NOT NULL,
	"protein_max" numeric NOT NULL,
	"carbs_min" numeric NOT NULL,
	"carbs_max" numeric NOT NULL,
	"fat_min" numeric NOT NULL,
	"fat_max" numeric NOT NULL,
	"macros_overridden" boolean DEFAULT false NOT NULL,
	"confidence" "food_confidence" NOT NULL,
	"status" "food_entry_status" NOT NULL,
	"supersedes_id" uuid,
	"note" text,
	CONSTRAINT "food_entry_no_self_correction" CHECK ("food_entries"."supersedes_id" <> "food_entries"."id"),
	CONSTRAINT "food_entry_subject" CHECK (num_nonnulls("food_entries"."food_id", "food_entries"."recipe_id", "food_entries"."free_text") = 1),
	CONSTRAINT "food_entry_amount" CHECK (num_nonnulls("food_entries"."grams", "food_entries"."portion_fraction") = 1
    and ("food_entries"."portion_grams" is null or "food_entries"."portion_fraction" is not null)
    and "food_entries"."grams" > 0 and "food_entries"."portion_fraction" > 0 and "food_entries"."portion_fraction" <= 1
    and "food_entries"."portion_grams" > 0 and "food_entries"."effective_grams" > 0),
	CONSTRAINT "food_entry_macro_ranges" CHECK (
    0 <= "food_entries"."kcal_min" and "food_entries"."kcal_min" <= "food_entries"."kcal_max"
    and 0 <= "food_entries"."protein_min" and "food_entries"."protein_min" <= "food_entries"."protein_max"
    and 0 <= "food_entries"."carbs_min" and "food_entries"."carbs_min" <= "food_entries"."carbs_max"
    and 0 <= "food_entries"."fat_min" and "food_entries"."fat_min" <= "food_entries"."fat_max")
);
--> statement-breakpoint
CREATE TABLE "foods" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_client" "client" NOT NULL,
	"name" text NOT NULL,
	"brand" text,
	"store" text,
	"basis" "weight_basis" NOT NULL,
	"kcal" numeric NOT NULL,
	"protein" numeric NOT NULL,
	"carbs" numeric NOT NULL,
	"fat" numeric NOT NULL,
	"unit_name" text,
	"unit_grams" numeric,
	"source" "food_source" NOT NULL,
	"label_confirmed" boolean DEFAULT false NOT NULL,
	"notes" text,
	"aliases" text[] DEFAULT '{}' NOT NULL,
	CONSTRAINT "food_macros_nonnegative" CHECK ("foods"."kcal" >= 0 and "foods"."protein" >= 0 and "foods"."carbs" >= 0 and "foods"."fat" >= 0),
	CONSTRAINT "food_unit_complete" CHECK (("foods"."unit_name" is null) = ("foods"."unit_grams" is null) and "foods"."unit_grams" > 0),
	CONSTRAINT "food_label_source" CHECK (not "foods"."label_confirmed" or "foods"."source" = 'label')
);
--> statement-breakpoint
CREATE TABLE "profile_kv" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_client" "client" NOT NULL,
	"key" text NOT NULL,
	"value" jsonb NOT NULL,
	CONSTRAINT "profile_kv_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "recipes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_client" "client" NOT NULL,
	"name" text NOT NULL,
	"ingredients" jsonb NOT NULL,
	"cooked_yield_g" numeric,
	"method" text,
	"notes" text,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "recipe_positive_yield" CHECK ("recipes"."cooked_yield_g" > 0),
	CONSTRAINT "recipe_positive_version" CHECK ("recipes"."version" > 0)
);
--> statement-breakpoint
ALTER TABLE "food_entries" ADD CONSTRAINT "food_entries_food_id_foods_id_fk" FOREIGN KEY ("food_id") REFERENCES "public"."foods"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "food_entries" ADD CONSTRAINT "food_entries_recipe_id_recipes_id_fk" FOREIGN KEY ("recipe_id") REFERENCES "public"."recipes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "food_entries" ADD CONSTRAINT "food_entries_supersedes_id_food_entries_id_fk" FOREIGN KEY ("supersedes_id") REFERENCES "public"."food_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "events_tool_idempotency_key" ON "events" USING btree ("tool","idempotency_key");--> statement-breakpoint
CREATE INDEX "food_entries_date_idx" ON "food_entries" USING btree ("date");--> statement-breakpoint
CREATE UNIQUE INDEX "food_entries_one_successor" ON "food_entries" USING btree ("supersedes_id");