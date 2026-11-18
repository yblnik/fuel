CREATE TYPE "public"."grocery_item_status" AS ENUM('needed', 'bought');--> statement-breakpoint
CREATE TABLE "day_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_client" "client" NOT NULL,
	"date" date NOT NULL,
	"note" text,
	CONSTRAINT "day_notes_date_unique" UNIQUE("date")
);
--> statement-breakpoint
CREATE TABLE "grocery_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_client" "client" NOT NULL,
	"list_id" uuid NOT NULL,
	"food_id" uuid,
	"free_text" text,
	"qty" numeric NOT NULL,
	"unit_name" text,
	"price_uah" numeric(12, 2),
	"status" "grocery_item_status" DEFAULT 'needed' NOT NULL,
	CONSTRAINT "grocery_item_subject" CHECK (num_nonnulls("grocery_items"."food_id", "grocery_items"."free_text") = 1),
	CONSTRAINT "grocery_item_qty" CHECK ("grocery_items"."qty" > 0),
	CONSTRAINT "grocery_item_price" CHECK ("grocery_items"."price_uah" >= 0)
);
--> statement-breakpoint
CREATE TABLE "grocery_lists" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_client" "client" NOT NULL,
	"name" text NOT NULL,
	"store" text,
	"budget_uah" numeric(12, 2),
	CONSTRAINT "grocery_list_budget" CHECK ("grocery_lists"."budget_uah" >= 0)
);
--> statement-breakpoint
CREATE TABLE "handoff_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_client" "client" NOT NULL,
	"singleton" boolean DEFAULT true NOT NULL,
	"note" text NOT NULL,
	CONSTRAINT "handoff_notes_singleton_unique" UNIQUE("singleton"),
	CONSTRAINT "handoff_singleton" CHECK ("handoff_notes"."singleton")
);
--> statement-breakpoint
CREATE TABLE "meal_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_client" "client" NOT NULL,
	"date" date NOT NULL,
	"slot" "meal_slot" NOT NULL,
	"food_id" uuid,
	"recipe_id" uuid,
	"grams" numeric NOT NULL,
	CONSTRAINT "meal_plan_subject" CHECK (num_nonnulls("meal_plans"."food_id", "meal_plans"."recipe_id") = 1),
	CONSTRAINT "meal_plan_weight" CHECK ("meal_plans"."grams" > 0)
);
--> statement-breakpoint
ALTER TABLE "grocery_items" ADD CONSTRAINT "grocery_items_list_id_grocery_lists_id_fk" FOREIGN KEY ("list_id") REFERENCES "public"."grocery_lists"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grocery_items" ADD CONSTRAINT "grocery_items_food_id_foods_id_fk" FOREIGN KEY ("food_id") REFERENCES "public"."foods"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meal_plans" ADD CONSTRAINT "meal_plans_food_id_foods_id_fk" FOREIGN KEY ("food_id") REFERENCES "public"."foods"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meal_plans" ADD CONSTRAINT "meal_plans_recipe_id_recipes_id_fk" FOREIGN KEY ("recipe_id") REFERENCES "public"."recipes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "grocery_items_list_idx" ON "grocery_items" USING btree ("list_id");--> statement-breakpoint
CREATE INDEX "meal_plans_date_idx" ON "meal_plans" USING btree ("date");