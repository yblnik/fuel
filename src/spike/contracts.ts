import { z } from 'zod';
import {
  correctEntryInput, dayNoteInput, getDayInput, getPlanInput, getRangeInput, getRecipeInput,
  groceryListInput, handoffNoteInput, logFoodInput, macroRanges, planMealsInput, searchFoodsInput,
  setEntryStatusInput, setPreferenceInput, upsertFoodInput, upsertRecipeInput,
} from '../domain/contracts.js';
import { bases, clients, confidences, foodSources, groceryStatuses, slots, statuses } from '../domain/model.js';

const knownTotal = z.object({ min: z.number(), max: z.number(), midpoint: z.number(), estimate: z.number().optional() });
const summaryItem = z.object({
  min: z.number().nullable(), max: z.number().nullable(), midpoint: z.number().nullable(),
  estimate: z.number().optional(),
  missing_entries: z.number().int().positive().optional(), known_subtotal: knownTotal.nullable().optional(),
});
const totals = z.object({ kcal: summaryItem, protein: summaryItem, carbs: summaryItem, fat: summaryItem });
const entry = z.object({
  id: z.uuid(), created_at: z.string(), updated_at: z.string(), created_by_client: z.enum(clients),
  date: z.iso.date(), eaten_at: z.string().nullable(), slot: z.enum(slots),
  food_id: z.uuid().nullable(), recipe_id: z.uuid().nullable(), free_text: z.string().nullable(),
  grams: z.number().nullable(), portion_fraction: z.number().nullable(), portion_grams: z.number().nullable(),
  effective_grams: z.number().nullable(), basis: z.enum(bases).nullable(), macros_overridden: z.boolean(),
  confidence: z.enum(confidences), status: z.enum(statuses), supersedes_id: z.uuid().nullable(),
  note: z.string().nullable(), macros: macroRanges, display_name: z.string().optional(),
});
const day = z.object({
  date: z.iso.date(), totals, note: z.string().nullable(),
  slots: z.array(z.object({ slot: z.enum(slots), entries: z.array(entry), totals })),
});

const audit = { id: z.uuid(), created_at: z.string(), updated_at: z.string(), created_by_client: z.enum(clients) };
const amounts = { kcal: z.number().nullable(), protein: z.number().nullable(), carbs: z.number().nullable(), fat: z.number().nullable() };
const food = z.object({
  ...audit, ...amounts, name: z.string(), brand: z.string().nullable(), store: z.string().nullable(), basis: z.enum(bases),
  unit_name: z.string().nullable(), unit_grams: z.number().nullable(), source: z.enum(foodSources),
  label_confirmed: z.boolean(), notes: z.string().nullable(), aliases: z.array(z.string()),
});
const recipe = z.object({
  ...audit, name: z.string(), ingredients: z.array(z.object({ food_id: z.uuid(), grams: z.number(), basis: z.enum(bases) })),
  cooked_yield_g: z.number().nullable(), method: z.string().nullable(), notes: z.string().nullable(),
  version: z.number().int(), draft: z.boolean(), macros_per_batch: z.object(amounts),
});
const planItem = z.object({
  ...audit, date: z.iso.date(), slot: z.enum(slots), grams: z.number(), food_id: z.uuid().nullable(),
  recipe_id: z.uuid().nullable(), display_name: z.string().optional(),
});
const plan = z.object({ start: z.iso.date(), end: z.iso.date(), items: z.array(planItem) });
const handoff = z.object({ note: z.string().nullable(), updated_at: z.string().nullable() });
const groceryList = z.object({ ...audit, name: z.string(), store: z.string().nullable(), budget_uah: z.number().nullable() });
const groceryItem = z.object({
  ...audit, list_id: z.uuid(), food_id: z.uuid().nullable(), free_text: z.string().nullable(), display_name: z.string(),
  qty: z.number(), unit_name: z.string().nullable(), price_uah: z.number().nullable(), status: z.enum(groceryStatuses),
});
const reads = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const writes = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

export const spikeTools = {
  get_context: {
    description: 'Call first. Read preferences, the last handoff note, pending entries, and today’s diary and meal plan. Show carbs per item and slot.',
    inputSchema: z.strictObject({}),
    outputSchema: z.object({
      today: day, pending: z.array(entry), instructions: z.string(), profile: z.record(z.string(), z.json()),
      plan, handoff, next_workout: z.null(),
    }),
    annotations: reads,
  },
  log_food: {
    description: 'Log food entries with macros and the amount actually eaten. Use a catalog food, a recipe, or free text. Reuse the same idempotency key when retrying. Test free-text names start with “Test ”.',
    inputSchema: logFoodInput,
    outputSchema: z.object({
      entries: z.array(entry), replayed: z.boolean(),
      duplicate_warnings: z.array(z.object({ entry_id: z.uuid(), similar_entry_id: z.uuid() })),
    }),
    annotations: { ...writes, idempotentHint: true },
  },
  get_day: {
    description: 'Read the diary and macro ranges for a Europe/Kyiv date. Omit the date for today.',
    inputSchema: getDayInput,
    outputSchema: day,
    annotations: reads,
  },
  get_range: {
    description: 'Read the diary and macro ranges for an inclusive date range of up to 366 days.',
    inputSchema: getRangeInput, outputSchema: z.object({ start: z.iso.date(), end: z.iso.date(), days: z.array(day), totals }), annotations: reads,
  },
  correct_entry: {
    description: 'Correct an active diary entry while preserving the original. Return the replacement entry and its ID.',
    inputSchema: correctEntryInput, outputSchema: entry, annotations: writes,
  },
  set_entry_status: {
    description: 'Mark a pending or planned diary entry eaten, skipped, or partly eaten. For a partial entry, send the fraction of the planned amount that was eaten.',
    inputSchema: setEntryStatusInput, outputSchema: entry, annotations: writes,
  },
  handoff_note: {
    description: 'Read or replace the shared handoff note for moving between assistants. Omit the note to read it.',
    inputSchema: handoffNoteInput, outputSchema: handoff, annotations: writes,
  },
  day_note: {
    description: 'Read or save a diary note for a Europe/Kyiv date. Use null to clear a note and omit it to read.',
    inputSchema: dayNoteInput, outputSchema: z.object({ date: z.iso.date(), note: z.string().nullable() }), annotations: { ...writes, destructiveHint: true },
  },
  search_foods: {
    description: 'Find catalog foods by name, brand, or Ukrainian and English aliases. Supports spelling variations.',
    inputSchema: searchFoodsInput, outputSchema: z.object({ foods: z.array(food) }), annotations: reads,
  },
  upsert_food: {
    description: 'Save a catalog food with macros per 100 g. Supply an existing ID to replace its details. Record the weight basis and label evidence accurately.',
    inputSchema: upsertFoodInput, outputSchema: food, annotations: writes,
  },
  get_recipe: {
    description: 'Read a recipe and its calculated batch macros.', inputSchema: getRecipeInput, outputSchema: recipe, annotations: reads,
  },
  upsert_recipe: {
    description: 'Save recipe ingredients and optionally a measured cooked yield. Supply the recipe ID to create a new version.',
    inputSchema: upsertRecipeInput, outputSchema: recipe, annotations: writes,
  },
  get_plan: {
    description: 'Read the meal plan for today or an inclusive date range. A meal plan does not add diary entries.',
    inputSchema: getPlanInput, outputSchema: plan, annotations: reads,
  },
  plan_meals: {
    description: 'In operation, choose an action to add foods or recipes to the meal plan, move an item to another date or slot, or remove it.',
    inputSchema: planMealsInput, outputSchema: z.object({ items: z.array(planItem), removed_id: z.uuid().nullable() }),
    annotations: { ...writes, destructiveHint: true },
  },
  grocery_list: {
    description: 'In operation, choose an action to list, read, or create grocery lists, add items, or mark items needed or bought. Prices are in UAH per line.',
    inputSchema: groceryListInput, outputSchema: z.object({
      lists: z.array(groceryList), list: groceryList.extend({
        items: z.array(groceryItem), priced_total_uah: z.number(), unpriced_items: z.number().int(), remaining_budget_uah: z.number().nullable(),
      }).nullable(),
    }), annotations: writes,
  },
  set_preference: {
    description: 'Save a JSON preference under a key. Call get_context to read preferences. Test preference keys start with test_.',
    inputSchema: setPreferenceInput, outputSchema: z.object({ ...audit, key: z.string(), value: z.json() }), annotations: writes,
  },
} as const;
export type SpikeTool = keyof typeof spikeTools;

export function spikeToolCatalog() {
  return (Object.keys(spikeTools) as SpikeTool[]).map((name) => {
    const { description, inputSchema, outputSchema, annotations } = spikeTools[name];
    return { name, description, inputSchema: inputSchema.toJSONSchema({ io: 'input' }), outputSchema: outputSchema.toJSONSchema(), annotations };
  });
}
