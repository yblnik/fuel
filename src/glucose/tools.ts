import { z } from 'zod';
import type { Database } from '../db/connect.js';
import { analysisInput, compareInput, createGlucose, glucoseInput, mealInput, period } from './analysis.js';
import { sources } from './schema.js';

const number = z.number().nullable();
const info = { unit: z.enum(['mmol/L','mg/dL']), target_mmol_l: z.object({ low: z.number(), high: z.number() }), warning: z.string() };
const reading = z.object({ ts: z.iso.datetime(), source: z.enum(sources), value: z.number(), trend: z.string().nullable() });
const numericRange = z.object({ min: number, max: number, midpoint: number, missing_entries: z.number().optional(),
  known_subtotal: z.object({ min: z.number(), max: z.number(), midpoint: z.number() }).nullish() });
const n = z.number().int().nonnegative();
const coverage_pct = z.number().min(0).max(100);
const comparison = z.object({
  ...info, ...period, minimum_meals: n, methodology: z.string(),
  entries: z.array(z.object({
    id: z.uuid(), name: z.string(), type: z.enum(['food','recipe']), n, total_meals: n, coverage_pct,
    mean_rise: number, mean_minutes_to_peak: number, time_in_range_pct: number,
    category: z.enum(['steady','big_rise','late_rise','mixed']).nullable(), confidence: z.enum(['insufficient','limited','higher']),
  })),
});
const read = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

export const glucoseTools = {
  get_glucose: {
    description: 'Read recorded CGM summaries in Kyiv dates. If requested, include points for up to seven days. Report sample count and coverage. Sandbox readings are simulated.',
    inputSchema: glucoseInput,
    outputSchema: z.object({
      ...info, ...period, dataset: z.enum(['personal','sandbox']), points: z.array(reading),
      summary: z.object({ n, coverage_pct, average: number, coefficient_of_variation_pct: number,
        reading_share_pct: z.object({ below: number, within: number, above: number }) }),
    }), annotations: read,
  },
  get_meal_response: {
    description: 'Describe recorded glucose before and after one timed, eaten diary entry and its meal group. Return data gaps, confounders and meal macros. No treatment advice.',
    inputSchema: mealInput,
    outputSchema: z.object({
      ...info, id: z.uuid(), start_ts: z.iso.datetime(), items: z.array(z.object({ id: z.uuid(), name: z.string() })),
      macros: z.object({ kcal: numericRange, protein: numericRange, carbs: numericRange, fat: numericRange }),
      baseline: number, peak: number, rise: number, value_at_2h: number, value_at_3h: number, minutes_to_peak: number,
      minutes_back_to_baseline: number, coverage_pct, coverage_5h_pct: coverage_pct, n,
      time_in_range_pct: number, warnings: z.array(z.string()), overlapping_meal: z.boolean(), curve: z.array(reading),
    }), annotations: read,
  },
  compare_foods: {
    description: 'Compare recorded meal response summaries for catalog foods or recipes. Report matched meal counts and coverage. At least three matched meals are required for a comparison.',
    inputSchema: compareInput, outputSchema: comparison, annotations: read,
  },
  food_scorecard: {
    description: 'Group well-sampled food or recipe responses by observed curve shape. Report confidence, counts, coverage, and foods with insufficient observations.',
    inputSchema: compareInput, outputSchema: comparison, annotations: read,
  },
  glucose_patterns: {
    description: 'Summarize recorded post-meal, overnight and workout-day glucose observations. Report counts and coverage without attributing causes or providing treatment advice.',
    inputSchema: analysisInput, outputSchema: z.object({
      ...info, ...period, n, minimum_meals: n, coverage_pct,
      biggest_rises: z.array(z.object({ entry_id: z.uuid(), date: z.iso.date(), rise: z.number(), coverage_pct })),
      groups: z.array(z.object({ name: z.string(), n, coverage_pct, mean_rise: number })),
      overnight: z.object({ n, readings: n, coverage_pct, average: number }),
    }), annotations: read,
  },
};

export type GlucoseTool = keyof typeof glucoseTools;
export function callGlucoseTool(db: Database, tool: GlucoseTool, payload: unknown) {
  const glucose = createGlucose(db);
  switch (tool) {
    case 'get_glucose': return glucose.getGlucose(payload);
    case 'get_meal_response': return glucose.getMealResponse(payload);
    case 'compare_foods': return glucose.compare(payload, false);
    case 'food_scorecard': return glucose.compare(payload, true);
    case 'glucose_patterns': return glucose.patterns(payload);
  }
}
