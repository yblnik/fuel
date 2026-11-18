import { Temporal } from '@js-temporal/polyfill';
import { and, asc, eq, gte, lt, ne } from 'drizzle-orm';
import type { Database, Transaction } from '../db/connect.js';
import { glucoseReadings } from './schema.js';

export const mgPerMmol = 18.0182;
export const minute = 60_000;
export const fiveMinutes = 5 * minute;
export const hour = 60 * minute;
export const day = 24 * hour;
export const kyiv = 'Europe/Kyiv';
export type Reading = typeof glucoseReadings.$inferSelect;

export function startOfDate(date: string) {
  return new Date(Temporal.PlainDate.from(date).toZonedDateTime(kyiv).epochMilliseconds);
}

export function readingTime(value: string, zone: string) {
  const normalized = value.trim().replace(' ', 'T');
  const point = /(?:Z|[+-]\d{2}:\d{2})$/i.test(normalized) ? Temporal.Instant.from(normalized)
    : Temporal.PlainDateTime.from(normalized).toZonedDateTime(zone, { disambiguation: 'reject' }).toInstant();
  return new Date(point.epochMilliseconds);
}

export function round(value: number, digits = 1) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function convert(mgdl: number, unit: 'mg/dL' | 'mmol/L') {
  return round(unit === 'mg/dL' ? mgdl : mgdl / mgPerMmol);
}

export function toMgdl(value: number, unit: 'mg/dL' | 'mmol/L') {
  return Math.round(unit === 'mg/dL' ? value : value * mgPerMmol);
}

export async function storeReadings(db: Database | Transaction, values: Reading[]) {
  const unique = [...new Map(values.map((row) => [`${row.ts.toISOString()}:${row.source}`, row])).values()];
  let inserted = 0;
  for (let i = 0; i < unique.length; i += 500) {
    inserted += (await db.insert(glucoseReadings).values(unique.slice(i, i + 500))
      .onConflictDoNothing().returning({ ts: glucoseReadings.ts })).length;
  }
  return { inserted, duplicates: values.length - inserted };
}

export async function readingsBetween(db: Database, start: Date, end: Date, sandbox = false) {
  const rows = await db.select().from(glucoseReadings).where(and(
    sandbox ? eq(glucoseReadings.source, 'dexcom_sandbox') : ne(glucoseReadings.source, 'dexcom_sandbox'),
    gte(glucoseReadings.ts, start), lt(glucoseReadings.ts, end),
  )).orderBy(asc(glucoseReadings.ts), asc(glucoseReadings.source));
  const byBucket = new Map<number, Reading>();
  for (const row of rows) {
    const bucket = Math.round(row.ts.getTime() / fiveMinutes);
    const existing = byBucket.get(bucket);
    if (!existing || (row.source === 'dexcom_api' && existing.source !== 'dexcom_api')) byBucket.set(bucket, row);
  }
  return [...byBucket.values()];
}

export function coverage(readings: Reading[], start: number, end: number) {
  const seen = new Set(readings.filter((row) => +row.ts >= start && +row.ts < end)
    .map((row) => Math.floor((+row.ts - start) / fiveMinutes)));
  return round(100 * seen.size / Math.ceil((end - start) / fiveMinutes));
}
