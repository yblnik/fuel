import { sql } from 'drizzle-orm';
import {
  boolean, check, date, foreignKey, index, integer, jsonb, numeric, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid,
} from 'drizzle-orm/pg-core';
import { bases, confidences, foodSources, groceryStatuses, slots, statuses } from '../domain/model.js';
import type { MacroAmounts } from '../domain/contracts.js';
import type { DuplicateWarning, RecipeIngredient } from '../domain/model.js';
import { auditFields } from './audit-fields.js';
export { client } from './audit-fields.js';
export { testOAuthClients, testOAuthRequests, testOAuthTokens } from '../spike/oauth-schema.js';
export { exercises, workoutTemplates, rotationState, workoutSessions, setLogs, bodyNotes, workoutCode, workoutStatus, equipment } from '../domain/training-schema.js';
export { glucoseReadings, dexcomConnections, source as glucoseSource, region as dexcomRegion } from '../glucose/schema.js';

export const basis = pgEnum('weight_basis', bases);
export const source = pgEnum('food_source', foodSources);
export const slot = pgEnum('meal_slot', slots);
export const confidence = pgEnum('food_confidence', confidences);
export const status = pgEnum('food_entry_status', statuses);

export const mealAiConnections = pgTable('meal_ai_connections', {
  provider: text().primaryKey(),
  credential: text().notNull(),
});

export const foods = pgTable('foods', {
  ...auditFields(),
  name: text().notNull(),
  brand: text(),
  store: text(),
  basis: basis().notNull(),
  kcal: numeric({ mode: 'number' }),
  protein: numeric({ mode: 'number' }),
  carbs: numeric({ mode: 'number' }),
  fat: numeric({ mode: 'number' }),
  unit_name: text(),
  unit_grams: numeric({ mode: 'number' }),
  source: source().notNull(),
  label_confirmed: boolean().default(false).notNull(),
  notes: text(),
  aliases: text().array().default(sql`'{}'`).notNull(),
}, (table) => [
  check('food_macros_nonnegative', sql`${table.kcal} >= 0 and ${table.protein} >= 0 and ${table.carbs} >= 0 and ${table.fat} >= 0`),
  check('food_unit_complete', sql`(${table.unit_name} is null) = (${table.unit_grams} is null) and ${table.unit_grams} > 0`),
  check('food_label_source', sql`not ${table.label_confirmed} or ${table.source} = 'label'`),
]);

export const recipes = pgTable('recipes', {
  ...auditFields(),
  name: text().notNull(),
  ingredients: jsonb().$type<RecipeIngredient[]>().notNull(),
  cooked_yield_g: numeric({ mode: 'number' }),
  method: text(),
  notes: text(),
  version: integer().default(1).notNull(),
  draft: boolean().default(false).notNull(),
}, (table) => [
  check('recipe_positive_yield', sql`${table.cooked_yield_g} > 0`),
  check('recipe_positive_version', sql`${table.version} > 0`),
]);

export const foodEntries = pgTable('food_entries', {
  ...auditFields(),
  date: date().notNull(),
  eaten_at: timestamp({ withTimezone: true }),
  slot: slot().notNull(),
  food_id: uuid().references(() => foods.id),
  recipe_id: uuid().references(() => recipes.id),
  free_text: text(),
  grams: numeric({ mode: 'number' }),
  portion_fraction: numeric({ mode: 'number' }),
  portion_grams: numeric({ mode: 'number' }),
  effective_grams: numeric({ mode: 'number' }),
  basis: basis(),
  kcal_min: numeric({ mode: 'number' }),
  kcal_max: numeric({ mode: 'number' }),
  protein_min: numeric({ mode: 'number' }),
  protein_max: numeric({ mode: 'number' }),
  carbs_min: numeric({ mode: 'number' }),
  carbs_max: numeric({ mode: 'number' }),
  fat_min: numeric({ mode: 'number' }),
  fat_max: numeric({ mode: 'number' }),
  macro_estimates: jsonb().$type<Partial<Record<keyof MacroAmounts, number>>>(),
  macros_overridden: boolean().default(false).notNull(),
  confidence: confidence().notNull(),
  status: status().notNull(),
  voided: boolean().default(false).notNull(),
  supersedes_id: uuid(),
  note: text(),
}, (table) => [
  index('food_entries_date_idx').on(table.date),
  uniqueIndex('food_entries_one_successor').on(table.supersedes_id).where(sql`not ${table.voided}`),
  foreignKey({ columns: [table.supersedes_id], foreignColumns: [table.id] }),
  check('food_entry_no_self_correction', sql`${table.supersedes_id} <> ${table.id}`),
  check('food_entry_subject', sql`num_nonnulls(${table.food_id}, ${table.recipe_id}, ${table.free_text}) = 1`),
  check('food_entry_amount', sql`num_nonnulls(${table.grams}, ${table.portion_fraction}) = 1
    and (${table.portion_grams} is null or ${table.portion_fraction} is not null)
    and ${table.grams} > 0 and ${table.portion_fraction} > 0 and ${table.portion_fraction} <= 1
    and ${table.portion_grams} > 0 and ${table.effective_grams} > 0`),
  check('food_entry_macro_ranges', sql`
    (${table.kcal_min} is null) = (${table.kcal_max} is null)
    and (${table.protein_min} is null) = (${table.protein_max} is null)
    and (${table.carbs_min} is null) = (${table.carbs_max} is null)
    and (${table.fat_min} is null) = (${table.fat_max} is null)
    and 0 <= ${table.kcal_min} and ${table.kcal_min} <= ${table.kcal_max}
    and 0 <= ${table.protein_min} and ${table.protein_min} <= ${table.protein_max}
    and 0 <= ${table.carbs_min} and ${table.carbs_min} <= ${table.carbs_max}
    and 0 <= ${table.fat_min} and ${table.fat_min} <= ${table.fat_max}`),
]);

export const profileKv = pgTable('profile_kv', {
  ...auditFields(),
  key: text().notNull().unique(),
  value: jsonb().$type<unknown>().notNull(),
});

export const dayNotes = pgTable('day_notes', {
  ...auditFields(),
  date: date().notNull().unique(),
  note: text(),
});

export const handoffNotes = pgTable('handoff_notes', {
  ...auditFields(),
  singleton: boolean().default(true).notNull().unique(),
  note: text().notNull(),
}, (table) => [check('handoff_singleton', sql`${table.singleton}`)]);

export const ownerSessions = pgTable('owner_sessions', {
  key_hash: text().primaryKey(),
  expires_at: timestamp({ withTimezone: true }).notNull(),
}, (table) => [index('owner_session_expiry').on(table.expires_at)]);

export const ownerUnlock = pgTable('owner_unlock', {
  id: text().primaryKey(),
  attempts: integer().notNull(),
  expires_at: timestamp({ withTimezone: true }).notNull(),
});

export const mealPlans = pgTable('meal_plans', {
  ...auditFields(),
  date: date().notNull(),
  slot: slot().notNull(),
  food_id: uuid().references(() => foods.id),
  recipe_id: uuid().references(() => recipes.id),
  grams: numeric({ mode: 'number' }).notNull(),
}, (table) => [
  index('meal_plans_date_idx').on(table.date),
  check('meal_plan_subject', sql`num_nonnulls(${table.food_id}, ${table.recipe_id}) = 1`),
  check('meal_plan_weight', sql`${table.grams} > 0`),
]);

export const groceryLists = pgTable('grocery_lists', {
  ...auditFields(),
  name: text().notNull(),
  store: text(),
  budget_uah: numeric({ mode: 'number', scale: 2, precision: 12 }),
}, (table) => [check('grocery_list_budget', sql`${table.budget_uah} >= 0`)]);

export const groceryStatus = pgEnum('grocery_item_status', groceryStatuses);
export const groceryItems = pgTable('grocery_items', {
  ...auditFields(),
  list_id: uuid().notNull().references(() => groceryLists.id),
  food_id: uuid().references(() => foods.id),
  free_text: text(),
  qty: numeric({ mode: 'number' }).notNull(),
  unit_name: text(),
  price_uah: numeric({ mode: 'number', scale: 2, precision: 12 }),
  status: groceryStatus().default('needed').notNull(),
}, (table) => [
  index('grocery_items_list_idx').on(table.list_id),
  check('grocery_item_subject', sql`num_nonnulls(${table.food_id}, ${table.free_text}) = 1`),
  check('grocery_item_qty', sql`${table.qty} > 0`),
  check('grocery_item_price', sql`${table.price_uah} >= 0`),
]);

export const events = pgTable('events', {
  ...auditFields(),
  tool: text().notNull(),
  input: jsonb().$type<unknown>().notNull(),
  result_ids: uuid().array().notNull(),
  idempotency_key: text(),
  request_hash: text(),
  duplicate_warnings: jsonb().$type<DuplicateWarning[]>(),
}, (table) => [
  uniqueIndex('events_tool_idempotency_key').on(table.tool, table.idempotency_key),
]);
