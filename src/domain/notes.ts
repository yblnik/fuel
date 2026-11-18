import { eq, sql } from 'drizzle-orm';
import type { Database } from '../db/connect.js';
import { dayNotes, handoffNotes } from '../db/schema.js';
import { recordEvent } from './audit.js';
import { dayNoteInput, handoffNoteInput } from './contracts.js';
import { kyivDate } from './dates.js';
import type { Client } from './model.js';

export function createNotes(db: Database, clock: () => Date) {
  async function getHandoff() {
    const [row] = await db.select({ note: handoffNotes.note, updated_at: handoffNotes.updated_at }).from(handoffNotes);
    return row ?? { note: null, updated_at: null };
  }

  return {
    getHandoff,

    async handoffNote(client: Client, payload: unknown) {
      const input = handoffNoteInput.parse(payload);
      if (input.note === undefined) return getHandoff();
      const values = { note: input.note };
      return db.transaction(async (tx) => {
        const [row] = await tx.insert(handoffNotes).values({ ...values, created_by_client: client })
          .onConflictDoUpdate({ target: handoffNotes.singleton, set: { ...values, updated_at: sql`now()` } }).returning();
        if (!row) throw new Error('Handoff note write returned no row.');
        await recordEvent(tx, client, 'handoff_note', input, [row.id]);
        return { note: row.note, updated_at: row.updated_at };
      });
    },

    async dayNote(client: Client, payload: unknown) {
      const input = dayNoteInput.parse(payload);
      const date = input.date ?? kyivDate(clock());
      if (input.note === undefined) {
        const [row] = await db.select({ note: dayNotes.note }).from(dayNotes).where(eq(dayNotes.date, date));
        return { date, note: row?.note ?? null };
      }
      const note = input.note;
      return db.transaction(async (tx) => {
        const [row] = await tx.insert(dayNotes).values({ date, note, created_by_client: client })
          .onConflictDoUpdate({ target: dayNotes.date, set: { note, updated_at: sql`now()` } }).returning();
        if (!row) throw new Error('Day note write returned no row.');
        await recordEvent(tx, client, 'day_note', { date, note }, [row.id]);
        return { date, note: row.note };
      });
    },
  };
}
