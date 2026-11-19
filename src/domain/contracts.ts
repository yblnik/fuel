import { z } from 'zod';
import { bases, confidences, foodSources, groceryStatuses, slots, statuses } from './model.js';

const grams = z.number().positive().max(100_000);
const fraction = z.number().min(0.000001).max(1);
const note = z.string().trim().max(8_000);
const name = z.string().trim().min(1).max(200);
const aliases = z.array(name).max(30);
const nutrient = z.number().min(0).max(10_000_000);
const range = z.strictObject({ min: nutrient, max: nutrient, estimate: nutrient.optional() }).refine(
  ({ min, max }) => min <= max,
  { message: 'The minimum must not exceed the maximum.', path: ['max'] },
).refine(({ min, max, estimate }) => estimate == null || (min <= estimate && estimate <= max), {
  message: 'The most likely estimate must be within the range.', path: ['estimate'],
});

export const macroAmounts = z.strictObject({
  kcal: nutrient.nullable(),
  protein: nutrient.nullable(),
  carbs: nutrient.nullable(),
  fat: nutrient.nullable(),
});
export const macroRanges = z.strictObject({ kcal: range.nullable(), protein: range.nullable(), carbs: range.nullable(), fat: range.nullable() });
export type MacroAmounts = z.infer<typeof macroAmounts>;
export type MacroRanges = z.infer<typeof macroRanges>;

export const upsertFoodInput = z.strictObject({
  id: z.uuid().optional(),
  name,
  brand: name.nullish(),
  store: name.nullish(),
  basis: z.enum(bases),
  macros_per_100g: macroAmounts,
  unit_name: name.nullish(),
  unit_grams: grams.nullish(),
  source: z.enum(foodSources),
  label_confirmed: z.boolean().default(false),
  notes: note.nullish(),
  aliases: aliases.default([]),
}).superRefine((value, context) => {
  if ((value.unit_name == null) !== (value.unit_grams == null)) {
    context.addIssue({ code: 'custom', path: ['unit_grams'], message: 'Provide both unit name and grams.' });
  }
  if (value.label_confirmed && value.source !== 'label') {
    context.addIssue({ code: 'custom', path: ['label_confirmed'], message: 'Only an actual label can be confirmed.' });
  }
});

export const upsertRecipeInput = z.strictObject({
  id: z.uuid().optional(),
  name,
  ingredients: z.array(z.strictObject({ food_id: z.uuid(), grams, basis: z.enum(bases) })).min(1).max(100),
  cooked_yield_g: grams.nullish(),
  method: note.nullish(),
  notes: note.nullish(),
});
export const getRecipeInput = z.strictObject({ recipe_id: z.uuid() });

const entryFields = {
  date: z.iso.date(),
  eaten_at: z.iso.datetime({ offset: true }).nullish(),
  slot: z.enum(slots),
  food_id: z.uuid().nullish(),
  recipe_id: z.uuid().nullish(),
  free_text: name.nullish(),
  grams: grams.nullish(),
  portion_fraction: fraction.nullish(),
  portion_grams: grams.nullish(),
  basis: z.enum(bases).nullish(),
  macros: macroRanges.nullish(),
  confidence: z.enum(confidences),
  status: z.enum(statuses),
  note: note.nullish(),
};

const entryObject = z.strictObject(entryFields);
export const foodEntryInput = entryObject.superRefine((value, context) => {
  const subjectCount = [value.food_id, value.recipe_id, value.free_text].filter(Boolean).length;
  if (subjectCount !== 1) {
    context.addIssue({ code: 'custom', path: ['food_id'], message: 'Provide exactly one food, recipe, or free-text name.' });
  }
  if ((value.grams == null) === (value.portion_fraction == null)) {
    context.addIssue({ code: 'custom', path: ['grams'], message: 'Provide exactly one of grams or portion fraction.' });
  }
  if (value.portion_grams != null && value.portion_fraction == null) {
    context.addIssue({ code: 'custom', path: ['portion_grams'], message: 'Reference grams require a portion fraction.' });
  }
  if (value.free_text != null && value.macros == null) {
    context.addIssue({ code: 'custom', path: ['macros'], message: 'Provide macro ranges for a free-text entry.' });
  }
});
export type FoodEntryInput = z.infer<typeof foodEntryInput>;

export const logFoodInput = z.strictObject({
  idempotency_key: z.string().trim().min(1).max(200),
  entries: z.array(foodEntryInput).min(1).max(100),
});
export const correctEntryInput = z.strictObject({
  entry_id: z.uuid(),
  changes: entryObject.partial().refine((changes) => Object.keys(changes).length > 0, {
    message: 'Provide at least one corrected field.',
  }),
});
export const setEntryStatusInput = z.strictObject({
  entry_id: z.uuid(),
  status: z.enum(['eaten', 'skipped', 'partially_eaten']),
  portion_fraction: fraction.optional(),
  eaten_at: entryFields.eaten_at,
}).superRefine((value, context) => {
  if (value.status === 'partially_eaten' && (value.portion_fraction == null || value.portion_fraction >= 1)) {
    context.addIssue({ code: 'custom', path: ['portion_fraction'], message: 'Provide the fraction actually eaten, below 1.' });
  }
  if (value.status !== 'partially_eaten' && value.portion_fraction != null) {
    context.addIssue({ code: 'custom', path: ['portion_fraction'], message: 'A fraction applies to partially eaten entries.' });
  }
});
export const getDayInput = z.strictObject({ date: z.iso.date().optional() });
export const getRangeInput = z.strictObject({ start: z.iso.date(), end: z.iso.date() }).superRefine(
  ({ start, end }, context) => {
    const days = (Date.parse(end) - Date.parse(start)) / 86_400_000 + 1;
    if (days < 1 || days > 366) {
      context.addIssue({ code: 'custom', path: ['end'], message: 'Provide an ordered range of at most 366 days.' });
    }
  },
);

export const setPreferenceInput = z.strictObject({
  key: z.string().trim().min(1).max(120),
  value: z.json(),
});

export const searchFoodsInput = z.strictObject({ query: name, limit: z.number().int().min(1).max(25).default(10) });
export const handoffNoteInput = z.strictObject({ note: z.string().trim().min(1).max(1_000).optional() });
export const dayNoteInput = z.strictObject({ date: z.iso.date().optional(), note: note.nullable().optional() });

const planItemInput = z.strictObject({
  date: z.iso.date(), slot: z.enum(slots), food_id: z.uuid().optional(), recipe_id: z.uuid().optional(), grams,
}).refine(({ food_id, recipe_id }) => Number(Boolean(food_id)) + Number(Boolean(recipe_id)) === 1, {
  message: 'Choose either a food or a recipe.', path: ['food_id'],
});
export const planMealsInput = z.strictObject({ operation: z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('add'), items: z.array(planItemInput).min(1).max(50) }),
  z.strictObject({ action: z.literal('move'), id: z.uuid(), date: z.iso.date(), slot: z.enum(slots).optional() }),
  z.strictObject({ action: z.literal('remove'), id: z.uuid() }),
]) });
export const getPlanInput = z.strictObject({ start: z.iso.date().optional(), end: z.iso.date().optional() })
  .refine(({ start, end }) => end == null || (start != null && getRangeInput.safeParse({ start, end }).success), {
    path: ['end'], message: 'Supply a start date and an ordered range of at most 366 days.',
  });

const uah = z.number().nonnegative().max(10_000_000).multipleOf(0.01);
const groceryItemInput = z.strictObject({
  food_id: z.uuid().optional(), free_text: name.optional(), qty: z.number().positive().max(100_000),
  unit_name: name.nullish(), price_uah: uah.nullish(),
}).refine(({ food_id, free_text }) => Number(Boolean(food_id)) + Number(Boolean(free_text)) === 1, {
  message: 'Choose either a catalog item or a free-text item.', path: ['food_id'],
});
export const groceryListInput = z.strictObject({ operation: z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list') }),
  z.strictObject({ action: z.literal('read'), list_id: z.uuid() }),
  z.strictObject({ action: z.literal('create'), name, store: name.nullish(), budget_uah: uah.nullish() }),
  z.strictObject({ action: z.literal('add'), list_id: z.uuid(), items: z.array(groceryItemInput).min(1).max(100) }),
  z.strictObject({ action: z.literal('set_status'), list_id: z.uuid(), item_id: z.uuid(), status: z.enum(groceryStatuses) }),
]) });
