import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { connect, requireDatabaseUrl } from '../db/connect.js';
import { events, exercises, foodEntries, foods, profileKv, recipes, rotationState, workoutTemplates } from '../db/schema.js';
import { recordEvent } from '../domain/audit.js';
import { macroColumns } from '../domain/macros.js';
import { parseExport } from './parse.js';

const client = 'import' as const;
const dryRun = process.argv.includes('--dry-run');
const file = process.argv.find((argument, i, args) => i > 1 && args[i - 1] === '--file');
const readStdin = async () => {
  let content = '';
  process.stdin.setEncoding('utf8');
  for await (const part of process.stdin) {
    content += part;
    if (content.length > 5_000_000) throw new Error('Export exceeds 5 MB.');
  }
  return content;
};

try {
  const content = (file ? await readFile(file, 'utf8') : await readStdin()).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trimEnd();
  const plan = parseExport(content);
  const report = {
    recovered_days: plan.days.length, pending_entries: plan.pending.length, catalog_references: plan.catalog.length,
    recipe_drafts: plan.recipes.length, preference_keys: plan.preferences.length,
    workout_templates: plan.workouts.map(({ code, exercises }) => ({ code, exercises: exercises.length })),
    rotation_next: 'A', skipped: plan.skipped,
  };

  if (dryRun) {
    console.log(JSON.stringify({ mode: 'dry-run', ...report }, null, 2));
  } else {
    const db = connect(requireDatabaseUrl());
    try {
      const result = await db.db.transaction(async (tx) => {
        const target = await tx.execute(sql`select current_database() as name, inet_client_addr() is null as local`);
        if (target.rows[0]?.name !== 'fuel' || target.rows[0]?.local !== true) return 'wrong_database';
        await tx.execute(sql`select pg_advisory_xact_lock(6, 1)`);
        const key = `food-gym-export:${plan.year}`;
        const request_hash = createHash('sha256').update(content).digest('hex');
        const [earlier] = await tx.select({ hash: events.request_hash }).from(events)
          .where(and(eq(events.tool, 'import_export'), eq(events.idempotency_key, key)));
        if (earlier) return earlier.hash === request_hash ? 'already_imported' : 'different_export';
        const duplicateDays = await tx.select({ date: foodEntries.date }).from(foodEntries)
          .where(inArray(foodEntries.date, plan.days.map(({ date }) => date))).limit(1);
        if (duplicateDays.length || (await tx.select({ id: workoutTemplates.id }).from(workoutTemplates).limit(1)).length) return 'existing_history';

        const ids: string[] = [];
        const saveIds = (rows: { id: string }[]) => ids.push(...rows.map(({ id }) => id));
        saveIds(await tx.insert(foodEntries).values([
          ...plan.days.map(({ date, macros, note }) => ({ date, ...macroColumns(macros), note, slot: 'other' as const, status: 'eaten' as const,
            free_text: 'Recovered daily total', portion_fraction: 1, macros_overridden: true, confidence: 'guess' as const, created_by_client: client })),
          ...plan.pending.map(({ date, name, grams, macros, note }) => ({ date, ...macroColumns(macros), note, slot: 'other' as const, status: 'pending' as const,
            free_text: `Recovered pending: ${name}`, grams, effective_grams: grams, macros_overridden: true, confidence: 'guess' as const, created_by_client: client })),
        ]).returning({ id: foodEntries.id }));

        if (plan.catalog.length) {
          const saved = await tx.insert(foods).values(plan.catalog.map(({ nutrients, ...product }) => ({ ...product, ...nutrients, created_by_client: client })))
            .returning({ id: foods.id });
          saveIds(saved);
        }
        if (plan.recipes.length) saveIds(await tx.insert(recipes).values(plan.recipes.map((recipe) => ({ ...recipe, ingredients: [], draft: true, created_by_client: client }))).returning({ id: recipes.id }));
        if (plan.preferences.length) saveIds(await tx.insert(profileKv).values(plan.preferences.map((pref) => ({ ...pref, created_by_client: client })))
          .onConflictDoNothing({ target: profileKv.key }).returning({ id: profileKv.id }));

        const titles = new Map<string, string>();
        for (const workout of plan.workouts) {
          const template = [];
          for (const { name, ...exercise } of workout.exercises) {
            let id = titles.get(name.toLowerCase());
            if (!id) {
              const [existing] = await tx.select({ id: exercises.id }).from(exercises).where(sql`lower(${exercises.name}) = lower(${name})`);
              const [saved] = existing ? [existing] : await tx.insert(exercises).values({ name, created_by_client: client }).returning({ id: exercises.id });
              if (!saved) throw new Error('Exercise import returned no record.');
              id = saved.id;
              titles.set(name.toLowerCase(), id);
              if (!existing) ids.push(id);
            }
            template.push({ ...exercise, exercise_id: id });
          }
          saveIds(await tx.insert(workoutTemplates).values({ code: workout.code, version: 1, exercises: template, created_by_client: client }).returning({ id: workoutTemplates.id }));
        }
        saveIds(await tx.insert(rotationState).values({ next: 'A', created_by_client: client }).onConflictDoNothing({ target: rotationState.singleton })
          .returning({ id: rotationState.id }));
        await recordEvent(tx, client, 'import_export', report, ids, { idempotency_key: key, request_hash });
        return 'imported';
      });
      const success = result === 'imported' || result === 'already_imported';
      console.log(JSON.stringify(success ? { mode: result, ...report } : { mode: 'refused', reason: result }, null, 2));
      if (!success) process.exitCode = 1;
    } finally {
      await db.close();
    }
  }
} catch (error) {
  // Never print a database error: it can include imported values in the query and parameters.
  const parseMessage = error instanceof Error && ['The source is not the expected Fuel Markdown export.', 'Required diary or workout sections could not be parsed.', 'Export exceeds 5 MB.'].includes(error.message);
  console.error(parseMessage ? error.message : 'Fuel import failed. The database transaction was rolled back.');
  process.exitCode = 1;
}
