import { parse } from 'csv-parse/sync';
import { DomainError } from '../domain/errors.js';
import type { Reading } from './values.js';
import { readingTime, toMgdl } from './values.js';

export function parseClarity(text: string, zone: string) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone }).format();
  } catch {
    throw new DomainError('invalid_input', 'Choose the time zone used in the Clarity export.');
  }
  const header = text.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0] ?? '';
  const delimiter = header.includes(';') ? ';' : header.includes('\t') ? '\t' : ',';
  let records: string[][];
  try {
    records = parse(text, { bom: true, delimiter, skip_empty_lines: true, relax_column_count: true, max_record_size: 32_768 });
  } catch {
    throw new DomainError('invalid_input', 'This Clarity CSV could not be read.');
  }
  const headings = records.shift()?.map((field) => field.trim().toLowerCase()) ?? [];
  const time = headings.findIndex((field) => /^(timestamp|date\/time)(\s|$)/.test(field));
  const event = headings.indexOf('event type');
  const mg = headings.findIndex((field) => field.startsWith('glucose value') && field.includes('mg/dl'));
  const mmol = headings.findIndex((field) => field.startsWith('glucose value') && field.includes('mmol/l'));
  if (time < 0 || event < 0 || (mg < 0 && mmol < 0)) {
    throw new DomainError('invalid_input', 'Export an English Clarity CSV with timestamps, event types and glucose units.');
  }
  const values: Reading[] = [];
  let unreadable = 0;
  let ignored = 0;
  for (const row of records) {
    if (!['egv', 'glucose'].includes(row[event]?.trim().toLowerCase() ?? '')) {
      ignored++;
      continue;
    }
    const fromMg = mg >= 0 && Boolean(row[mg]?.trim());
    const raw = row[fromMg ? mg : mmol]?.trim().replace(',', '.') ?? '';
    const value = Number(raw);
    try {
      if (!/^\d+(?:\.\d+)?$/.test(raw) || value <= 0) throw new RangeError();
      const mgdl = toMgdl(value, fromMg ? 'mg/dL' : 'mmol/L');
      if (mgdl <= 0 || mgdl > 1_000) throw new RangeError();
      values.push({ ts: readingTime(row[time] ?? '', zone), mgdl, source: 'clarity_csv', trend: null, trend_rate: null });
    } catch {
      unreadable++;
    }
  }
  if (!values.length) throw new DomainError('invalid_input', 'No numeric glucose readings were found. Check the export and its time zone.');
  return { values, ignored, unreadable };
}
