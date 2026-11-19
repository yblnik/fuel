import { asc, ne } from 'drizzle-orm';
import type { Database } from '../db/connect.js';
import * as schema from '../db/schema.js';
import { nutrients } from '../domain/macros.js';

async function snapshot(db: Database) {
  return db.transaction(async (tx) => ({
    version: 1,
    exported_at: new Date().toISOString(),
    food_entries: await tx.select().from(schema.foodEntries).orderBy(asc(schema.foodEntries.date), asc(schema.foodEntries.created_at)),
    foods: await tx.select().from(schema.foods),
    recipes: await tx.select().from(schema.recipes),
    meal_plans: await tx.select().from(schema.mealPlans),
    day_notes: await tx.select().from(schema.dayNotes),
    handoff: await tx.select().from(schema.handoffNotes),
    profile: await tx.select().from(schema.profileKv),
    grocery_lists: await tx.select().from(schema.groceryLists),
    grocery_items: await tx.select().from(schema.groceryItems),
    exercises: await tx.select().from(schema.exercises),
    workout_templates: await tx.select().from(schema.workoutTemplates),
    workout_sessions: await tx.select().from(schema.workoutSessions),
    set_logs: await tx.select().from(schema.setLogs),
    body_notes: await tx.select().from(schema.bodyNotes),
    glucose_readings: await tx.select().from(schema.glucoseReadings).where(ne(schema.glucoseReadings.source, 'dexcom_sandbox'))
      .orderBy(asc(schema.glucoseReadings.ts)),
    rotation: await tx.select().from(schema.rotationState),
    event_history: await tx.select({
      id: schema.events.id, tool: schema.events.tool, time: schema.events.created_at,
      client: schema.events.created_by_client, entries: schema.events.result_ids,
    }).from(schema.events).orderBy(asc(schema.events.created_at)),
  }), { isolationLevel: 'repeatable read', accessMode: 'read only' });
}

function cell(value: number | boolean | string | Date | null) {
  if (value == null) return '';
  if (typeof value !== 'string') return String(value instanceof Date ? value.toISOString() : value);
  const text = /^[=+@-]/.test(value.trimStart()) || /^[\t\r\n]/.test(value) ? "'" + value : value;
  return '"' + text.replaceAll('"', '""') + '"';
}

async function diaryCSV(db: Database) {
  return db.transaction(async (tx) => {
    const entries = await tx.select().from(schema.foodEntries).orderBy(asc(schema.foodEntries.date), asc(schema.foodEntries.created_at));
    const subjects = new Map([
      ...await tx.select({ id: schema.foods.id, name: schema.foods.name }).from(schema.foods),
      ...await tx.select({ id: schema.recipes.id, name: schema.recipes.name }).from(schema.recipes),
    ].map(({ id, name }) => [id, name]));
    const columns = [
      'id', 'date', 'eaten_at', 'slot', 'name', 'grams', 'portion_fraction', 'portion_grams', 'effective_grams', 'basis', 'status',
      'kcal_min', 'kcal_max', 'protein_min', 'protein_max', 'carbs_min', 'carbs_max', 'fat_min', 'fat_max', 'confidence',
      'voided', 'supersedes_id', 'note', 'created_by_client', 'created_at',
    ] as const;
    const rows = entries.map((entry) => [
      ...columns.map((key) => cell(key === 'name'
        ? entry.free_text ?? subjects.get(entry.food_id ?? entry.recipe_id ?? '') ?? null : entry[key])),
      ...nutrients.map(key => cell(entry.macro_estimates?.[key] ?? null)),
    ].join(','));
    const headings = [...columns, ...nutrients.map(key => key + '_estimate')];
    return '\uFEFF' + [headings.join(','), ...rows].join('\r\n') + '\r\n';
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
}

export async function exportFuel(db: Database, format: 'json' | 'csv') {
  if (format === 'csv') return diaryCSV(db);
  return JSON.stringify(await snapshot(db));
}
