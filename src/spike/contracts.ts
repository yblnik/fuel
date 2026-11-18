import { z } from 'zod';
import { getDayInput, logFoodInput, macroRanges } from '../domain/contracts.js';
import { bases, clients, confidences, slots, statuses } from '../domain/model.js';

const summaryItem = z.object({ min: z.number(), max: z.number(), midpoint: z.number() });
const totals = z.object({ kcal: summaryItem, protein: summaryItem, carbs: summaryItem, fat: summaryItem });
const entry = z.object({
  id: z.uuid(), created_at: z.string(), updated_at: z.string(), created_by_client: z.enum(clients),
  date: z.iso.date(), eaten_at: z.string().nullable(), slot: z.enum(slots),
  food_id: z.uuid().nullable(), recipe_id: z.uuid().nullable(), free_text: z.string().nullable(),
  grams: z.number().nullable(), portion_fraction: z.number().nullable(), portion_grams: z.number().nullable(),
  effective_grams: z.number().nullable(), basis: z.enum(bases).nullable(), macros_overridden: z.boolean(),
  confidence: z.enum(confidences), status: z.enum(statuses), supersedes_id: z.uuid().nullable(),
  note: z.string().nullable(), macros: macroRanges,
});
const day = z.object({
  date: z.iso.date(), totals,
  slots: z.array(z.object({ slot: z.enum(slots), entries: z.array(entry), totals })),
});

export const spikeTools = {
  get_context: {
    description: 'Call first. Read today’s synthetic food diary, with carbs per item and meal slot.',
    inputSchema: z.strictObject({}),
    outputSchema: z.object({ today: day, pending: z.array(entry), instructions: z.string() }),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  log_food: {
    description: 'Log synthetic food entries in the test diary. Each food name must start with “Test ”. Use invented portions, macro ranges, and an idempotency key. Reuse the key when retrying the same batch.',
    inputSchema: logFoodInput,
    outputSchema: z.object({
      entries: z.array(entry), replayed: z.boolean(),
      duplicate_warnings: z.array(z.object({ entry_id: z.uuid(), similar_entry_id: z.uuid() })),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  get_day: {
    description: 'Read the test diary and macro ranges for a Europe/Kyiv date. Omit the date for today.',
    inputSchema: getDayInput,
    outputSchema: day,
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
} as const;
export type SpikeTool = keyof typeof spikeTools;

export function spikeToolCatalog() {
  return (Object.keys(spikeTools) as SpikeTool[]).map((name) => {
    const { description, inputSchema, outputSchema, annotations } = spikeTools[name];
    return { name, description, inputSchema: inputSchema.toJSONSchema({ io: 'input' }), outputSchema: outputSchema.toJSONSchema(), annotations };
  });
}
