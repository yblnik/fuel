import { z } from 'zod';
import { macroRanges } from '../domain/contracts.js';
import { bases } from '../domain/model.js';

const grams = z.number().positive().max(3_000);
const mealItem = z.strictObject({ food: z.string().trim().min(1).max(90), grams: grams.nullable() });
const portion = z.strictObject({ min: grams, max: grams }).refine(({ min, max }) => min <= max);
export const localMeal = z.strictObject({ items: z.array(mealItem).max(6) });
export const observedMeal = z.strictObject({ items: z.array(mealItem.extend({
  basis: z.enum(bases).nullish(),
  portion: portion.nullish(),
  nutrition: macroRanges.nullish(),
  assumption: z.string().trim().max(160).nullish(),
})).max(6) });
export type ObservedItem = z.infer<typeof observedMeal>['items'][number];

function object(properties: Record<string, object>) {
  return { type: 'object', required: Object.keys(properties), additionalProperties: false, properties };
}
const nullable = (value: object) => ({ anyOf: [value, { type: 'null' }] });
const range = nullable(object({ min: { type: 'number' }, max: { type: 'number' } }));
const nutritionRange = nullable(object({
  estimate: { type: 'number' }, min: { type: 'number' }, max: { type: 'number' },
}));
export const chatMealSchema = object({
  items: { type: 'array', items: object({
    food: { type: 'string' }, grams: { type: ['number', 'null'] },
    basis: nullable({ type: 'string', enum: bases }),
    portion: range,
    nutrition: nullable(object({ kcal: nutritionRange, protein: nutritionRange, carbs: nutritionRange, fat: nutritionRange })),
    assumption: { type: ['string', 'null'] },
  }) },
});
