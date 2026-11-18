import { createHash } from 'node:crypto';
import { and, asc, between, desc, eq, getTableColumns, inArray, notExists, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Database, Transaction } from '../db/connect.js';
import { dayNotes, events, foodEntries, foods, recipes } from '../db/schema.js';
import { recordEvent } from './audit.js';
import { correctEntryInput, getDayInput, getRangeInput, logFoodInput, setEntryStatusInput } from './contracts.js';
import { diaryDates, kyivDate } from './dates.js';
import { applyEntryPatch, materializeEntry, presentEntry } from './entry.js';
import type { EntryRow } from './entry.js';
import { DomainError } from './errors.js';
import { summarizeMacros } from './macros.js';
import { countedStatuses, slots } from './model.js';
import type { Client, DuplicateWarning } from './model.js';

const successors = alias(foodEntries, 'successors');
type Entry = ReturnType<typeof presentEntry> & { display_name?: string };

function activeEntries(db: Database | Transaction) {
  return notExists(db.select({ id: successors.id }).from(successors).where(eq(successors.supersedes_id, foodEntries.id)));
}

function countedMacros(entries: Entry[]) {
  return entries.flatMap((entry) => countedStatuses.some((status) => entry.status === status) ? [entry.macros] : []);
}

function summarizeDay(date: string, entries: Entry[], note: string | null) {
  const bySlot = new Map<Entry['slot'], Entry[]>();
  for (const entry of entries) {
    const existing = bySlot.get(entry.slot);
    if (existing) existing.push(entry);
    else bySlot.set(entry.slot, [entry]);
  }
  return {
    date,
    note,
    totals: summarizeMacros(countedMacros(entries)),
    slots: slots.flatMap((slot) => {
      const group = bySlot.get(slot);
      return group ? [{ slot, entries: group, totals: summarizeMacros(countedMacros(group)) }] : [];
    }),
  };
}

function fingerprint(entries: ReturnType<typeof logFoodInput.parse>['entries']) {
  const normalized = JSON.stringify(entries, (_key, value: unknown) => {
    if (value == null || Array.isArray(value) || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).filter(([, field]) => field != null).sort(([a], [b]) => a.localeCompare(b)));
  });
  return createHash('sha256').update(normalized).digest('hex');
}

function descriptionKey(entry: Pick<EntryRow, 'food_id' | 'recipe_id' | 'free_text'>) {
  if (entry.food_id) return `food:${entry.food_id}`;
  if (entry.recipe_id) return `recipe:${entry.recipe_id}`;
  return `text:${entry.free_text?.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ')}`;
}

function findSimilar(entry: EntryRow, candidates: EntryRow[]) {
  const grams = entry.effective_grams;
  if (grams == null || entry.status === 'skipped') return undefined;
  const key = descriptionKey(entry);
  return candidates.find((candidate) => candidate.date === entry.date && candidate.status !== 'skipped'
    && descriptionKey(candidate) === key && candidate.effective_grams != null
    && Math.abs(grams - candidate.effective_grams) <= candidate.effective_grams * 0.1);
}

function labeledEntries(db: Database) {
  return db.select({ ...getTableColumns(foodEntries), display_name: sql<string>`coalesce(${foods.name}, ${recipes.name}, ${foodEntries.free_text})` })
    .from(foodEntries).leftJoin(foods, eq(foodEntries.food_id, foods.id)).leftJoin(recipes, eq(foodEntries.recipe_id, recipes.id));
}

async function diaryRows(db: Database, start: string, end: string) {
  const rows = await labeledEntries(db).where(and(between(foodEntries.date, start, end), activeEntries(db)))
    .orderBy(asc(foodEntries.date), asc(foodEntries.eaten_at), asc(foodEntries.created_at), asc(foodEntries.id));
  return rows.map(({ display_name, ...row }) => ({ ...presentEntry(row), display_name }));
}

export function createDiary(db: Database, clock: () => Date) {
  async function supersede(
    client: Client,
    tool: string,
    input: { entry_id: string },
    makePatch: (previous: EntryRow) => Parameters<typeof applyEntryPatch>[1],
  ) {
    return db.transaction(async (tx) => {
      const [previous] = await tx.select().from(foodEntries).where(eq(foodEntries.id, input.entry_id)).for('update');
      if (!previous) throw new DomainError('not_found', 'Diary entry was not found.');
      const [successor] = await tx.select({ id: foodEntries.id }).from(foodEntries)
        .where(eq(foodEntries.supersedes_id, previous.id));
      if (successor) throw new DomainError('conflict', 'This diary entry has already been superseded. Refresh the diary.');

      const changes = makePatch(previous);
      const values = await materializeEntry(tx, applyEntryPatch(previous, changes), previous, Object.hasOwn(changes, 'macros'));
      const [row] = await tx.insert(foodEntries).values({ ...values, supersedes_id: previous.id, created_by_client: client }).returning();
      if (!row) throw new Error('Diary correction returned no row.');
      await recordEvent(tx, client, tool, input, [row.id]);
      return presentEntry(row);
    });
  }

  return {
    async getPending() {
      const rows = await labeledEntries(db).where(and(eq(foodEntries.status, 'pending'), activeEntries(db)))
        .orderBy(desc(foodEntries.date), desc(foodEntries.created_at), asc(foodEntries.id)).limit(50);
      return rows.map(({ display_name, ...row }) => ({ ...presentEntry(row), display_name }));
    },

    async logFood(client: Client, payload: unknown) {
      const input = logFoodInput.parse(payload);
      const request_hash = fingerprint(input.entries);
      return db.transaction(async (tx) => {
        // Scope the key to the tool across all clients and serialize writes for duplicate checks per diary day.
        await tx.execute(sql`select pg_advisory_xact_lock(1, hashtext(${input.idempotency_key}))`);
        const [previous] = await tx.select().from(events).where(and(eq(events.tool, 'log_food'), eq(events.idempotency_key, input.idempotency_key)));
        if (previous) {
          if (previous.request_hash !== request_hash) {
            throw new DomainError('conflict', 'This idempotency key belongs to a different batch.');
          }
          const saved = await tx.select().from(foodEntries).where(inArray(foodEntries.id, previous.result_ids));
          const byId = new Map(saved.map((row) => [row.id, row]));
          const entries = previous.result_ids.map((id) => {
            const row = byId.get(id);
            if (!row) throw new Error('An audited diary entry is missing.');
            return presentEntry(row);
          });
          return { entries, replayed: true, duplicate_warnings: previous.duplicate_warnings ?? [] };
        }

        const dates = [...new Set(input.entries.map(({ date }) => date))].sort();
        for (const date of dates) {
          await tx.execute(sql`select pg_advisory_xact_lock(2, ${Number(date.replaceAll('-', ''))}::integer)`);
        }
        const candidates = await tx.select().from(foodEntries).where(and(inArray(foodEntries.date, dates), activeEntries(tx)))
          .orderBy(asc(foodEntries.created_at), asc(foodEntries.id));
        const inserted: EntryRow[] = [];
        const duplicate_warnings: DuplicateWarning[] = [];
        for (const entry of input.entries) {
          const values = await materializeEntry(tx, entry);
          const [row] = await tx.insert(foodEntries).values({ ...values, created_by_client: client }).returning();
          if (!row) throw new Error('Diary write returned no row.');
          const similar = findSimilar(row, candidates);
          if (similar) duplicate_warnings.push({ entry_id: row.id, similar_entry_id: similar.id });
          candidates.push(row);
          inserted.push(row);
        }
        await recordEvent(tx, client, 'log_food', input, inserted.map(({ id }) => id), {
          idempotency_key: input.idempotency_key, request_hash, duplicate_warnings,
        });
        return { entries: inserted.map(presentEntry), replayed: false, duplicate_warnings };
      });
    },

    async correctEntry(client: Client, payload: unknown) {
      const input = correctEntryInput.parse(payload);
      return supersede(client, 'correct_entry', input, () => input.changes);
    },

    async setEntryStatus(client: Client, payload: unknown) {
      const input = setEntryStatusInput.parse(payload);
      return supersede(client, 'set_entry_status', input, (previous) => {
        if (previous.status !== 'pending' && previous.status !== 'planned') {
          throw new DomainError('conflict', 'Only pending or planned entries can be resolved here. Use a correction for other changes.');
        }
        const status = { status: input.status, eaten_at: input.eaten_at ?? previous.eaten_at?.toISOString() };
        if (input.portion_fraction == null) return status;
        if (previous.effective_grams == null) {
          return { ...status, portion_fraction: previous.portion_fraction! * input.portion_fraction };
        }
        return { ...status, portion_fraction: input.portion_fraction, portion_grams: previous.effective_grams };
      });
    },

    async getDay(payload: unknown) {
      const date = getDayInput.parse(payload).date ?? kyivDate(clock());
      const [entries, notes] = await Promise.all([
        diaryRows(db, date, date), db.select({ note: dayNotes.note }).from(dayNotes).where(eq(dayNotes.date, date)),
      ]);
      return summarizeDay(date, entries, notes[0]?.note ?? null);
    },

    async getRange(payload: unknown) {
      const { start, end } = getRangeInput.parse(payload);
      const [entries, notes] = await Promise.all([
        diaryRows(db, start, end), db.select({ date: dayNotes.date, note: dayNotes.note }).from(dayNotes).where(between(dayNotes.date, start, end)),
      ]);
      const byDate = new Map<string, Entry[]>();
      for (const entry of entries) {
        const existing = byDate.get(entry.date);
        if (existing) existing.push(entry);
        else byDate.set(entry.date, [entry]);
      }
      const notesByDate = new Map(notes.map(({ date, note }) => [date, note]));
      const days = diaryDates(start, end).map((date) => summarizeDay(date, byDate.get(date) ?? [], notesByDate.get(date) ?? null));
      return { start, end, days, totals: summarizeMacros(countedMacros(entries)) };
    },
  };
}
