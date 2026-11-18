DROP INDEX "food_entries_one_successor";--> statement-breakpoint
ALTER TABLE "food_entries" ADD COLUMN "voided" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "food_entries_one_successor" ON "food_entries" USING btree ("supersedes_id") WHERE not "food_entries"."voided";