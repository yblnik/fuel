import { sql } from 'drizzle-orm';
import { check, integer, numeric, pgEnum, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core';

export const sources = ['dexcom_api', 'clarity_csv', 'dexcom_sandbox'] as const;
export const regions = ['sandbox', 'us', 'eu', 'jp'] as const;
export const source = pgEnum('glucose_source', sources);
export const region = pgEnum('dexcom_region', regions);

export const glucoseReadings = pgTable('glucose_readings', {
  ts: timestamp({ withTimezone: true }).notNull(),
  source: source().notNull(),
  mgdl: integer().notNull(),
  trend: text(),
  trend_rate: numeric({ mode: 'number' }),
}, (table) => [
  primaryKey({ columns: [table.ts, table.source] }),
  check('glucose_positive', sql`${table.mgdl} > 0`),
]);

export const dexcomConnections = pgTable('dexcom_connections', {
  region: region().primaryKey(),
  credential: text().notNull(),
  subject_hash: text(),
  last_sync_at: timestamp({ withTimezone: true }),
});
