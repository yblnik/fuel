import { sql } from 'drizzle-orm';
import type { Database } from '../db/connect.js';
import { profileKv } from '../db/schema.js';
import { recordEvent } from './audit.js';
import { createCatalog } from './catalog.js';
import { setPreferenceInput } from './contracts.js';
import { createDiary } from './diary.js';
import type { Client } from './model.js';

export function createFuel(db: Database, clock = () => new Date()) {
  return {
    ...createCatalog(db),
    ...createDiary(db, clock),

    async getProfile() {
      const rows = await db.select({ key: profileKv.key, value: profileKv.value }).from(profileKv);
      return Object.fromEntries(rows.map(({ key, value }) => [key, value]));
    },

    async setPreference(client: Client, payload: unknown) {
      const input = setPreferenceInput.parse(payload);
      const value = sql`${JSON.stringify(input.value)}::jsonb`;
      return db.transaction(async (tx) => {
        const [row] = await tx.insert(profileKv).values({ key: input.key, value, created_by_client: client })
          .onConflictDoUpdate({ target: profileKv.key, set: { value, updated_at: sql`now()` } }).returning();
        if (!row) throw new Error('Preference write returned no row.');
        await recordEvent(tx, client, 'set_preference', input, [row.id]);
        return row;
      });
    },
  };
}
