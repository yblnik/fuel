import { createHash, randomUUID, scryptSync } from 'node:crypto';
import { serve } from '@hono/node-server';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import EmbeddedPostgres from 'embedded-postgres';
import getPort from 'get-port';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { output } from 'zod';
import { createApp } from '../src/app.js';
import { connect } from '../src/db/connect.js';
import { dexcomConnections, events, foodEntries } from '../src/db/schema.js';
import type { FoodEntryInput } from '../src/domain/contracts.js';
import { createFuel } from '../src/domain/fuel.js';
import { createDiary } from '../src/domain/diary.js';
import { createTraining } from '../src/domain/training.js';
import { parseClarity } from '../src/glucose/clarity.js';
import { createDexcom, importPersonalGlucose } from '../src/glucose/dexcom.js';
import { callGlucoseTool, glucoseTools } from '../src/glucose/tools.js';
import { estimateMeal, parseChatEstimate } from '../src/private/meal-estimate.js';
import { spikeTools } from '../src/spike/contracts.js';
import type { SpikeTool } from '../src/spike/contracts.js';

const date = '2026-11-18';
const nutrition = { kcal: 250, protein: 10, carbs: 40, fat: 5 };
const estimate = {
  kcal: { min: 100, max: 180 },
  protein: { min: 5, max: 9 },
  carbs: { min: 10, max: 20 },
  fat: { min: 2, max: 6 },
};

let directory: string;
let postgres: EmbeddedPostgres;
let started = false;
let connection: ReturnType<typeof connect>;
let spikeConnection: ReturnType<typeof connect>;
let fuel: ReturnType<typeof createFuel>;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'fuel-test-'));
  const port = await getPort();
  const password = randomUUID();
  postgres = new EmbeddedPostgres({
    databaseDir: join(directory, 'data'),
    port,
    user: 'fuel',
    password,
    authMethod: 'scram-sha-256',
    postgresFlags: ['-h', '127.0.0.1'],
    onLog: () => {},
  });
  await postgres.initialise();
  await postgres.start();
  started = true;
  connection = connect(`postgresql://fuel:${password}@127.0.0.1:${port}/postgres`);
  await migrate(connection.db, { migrationsFolder: './drizzle' });
  await connection.db.execute(sql`create database fuel_spike`);
  spikeConnection = connect(`postgresql://fuel:${password}@127.0.0.1:${port}/fuel_spike`);
  await migrate(spikeConnection.db, { migrationsFolder: './drizzle' });
  fuel = createFuel(connection.db, () => new Date('2026-11-17T22:10:00Z'));
}, 75_000);

afterAll(async () => {
  await connection?.close();
  await spikeConnection?.close();
  try {
    if (started) await postgres.stop();
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 4 });
  }
}, 20_000);

beforeEach(async () => {
  const clearDiary = sql`truncate events, food_entries, recipes, foods, profile_kv, meal_plans,
    grocery_items, grocery_lists, handoff_notes, day_notes, exercises, workout_templates, rotation_state,
    workout_sessions, set_logs, body_notes, owner_sessions, owner_unlock, glucose_readings, dexcom_connections, meal_ai_connections`;
  await Promise.all([connection.db.execute(clearDiary), spikeConnection.db.execute(clearDiary)]);
});

it('calculates a photo meal from known nutrition profiles and carries missing information through', async () => {
  const transport: typeof fetch = async (url, init) => {
    expect(url).toBe('http://127.0.0.1:8814/v1/chat/completions');
    const prompt = JSON.parse(String(init?.body));
    expect(prompt.messages[0].content[1].image_url.url).toMatch(/^data:image\/jpeg;base64,/);
    return Response.json({ choices: [{ message: { content: JSON.stringify({ items: [
      { food: 'Cooked pasta', grams: 150 },
      { food: 'Banana', grams: 100 },
      { food: 'Banana', grams: 100 },
      { food: 'Grilled chicken wings', grams: null },
      { food: 'Unlabelled drink', grams: null },
    ] }) } }] });
  };
  const result = await estimateMeal(connection.db, { note: '150 g cooked pasta', lang: 'en', photo: Buffer.from([0xff, 0xd8, 0xff]) }, transport);
  expect(result.items).toHaveLength(4);
  expect(result.items[0]).toMatchObject({ amount: { measured: true, grams: 150, min: 150, max: 150 },
    basis: 'cooked', macros: { carbs: { min: 46.29, max: 46.29 } } });
  expect(result.items[1]).toMatchObject({ amount: { measured: false, min: 65, max: 135 },
    macros: { carbs: { min: 14.85, max: 30.83 } } });
  expect(result.items[2]).toMatchObject({ amount: { grams: 85, typical: true }, macros: { carbs: { min: 0, max: 0 } } });
  expect(result.items[3]).toMatchObject({ amount: null, source: null, macros: { carbs: null, kcal: null } });
  const only = await estimateMeal(connection.db, { note: '120 g cooked chicken only. I did not eat the sides.', lang: 'en',
    photo: Buffer.from([0xff, 0xd8, 0xff]) }, async () => { throw new Error('Explicit foods should take priority'); });
  expect(only.items).toMatchObject([{ amount: { measured: true, grams: 120 }, macros: { carbs: { min: 0, max: 0 } } }]);
  const app = createApp(connection.db, undefined, 'a'.repeat(64));
  const form = new FormData();
  form.set('note', 'pasta');
  expect((await app.request('/personal/api/meal-estimate', {
    method: 'POST', headers: { Origin: 'https://resalecommunity.store' }, body: form,
  })).status).toBe(401);
});

it('uses named syrnyky instead of a pancake guess and recalculates saved corrections', async () => {
  const detected = [{ food: 'Pancakes', grams: 145 }, { food: 'Banana', grams: 90 }];
  const guessed = await estimateMeal(connection.db, { note: '', detected });
  expect(guessed.items[0]!.reference).toContain('Pancakes, plain');
  const named = await estimateMeal(connection.db, { note: 'Це сирники, а не млинці.', detected });
  expect(named.items.map(item => item.name)).toEqual(['Сирники', 'Banana']);
  expect(named.items[0]).toMatchObject({ amount: { grams: 145, measured: false }, basis: 'cooked' });
  const weighed = await estimateMeal(connection.db, { note: '110 г сирники', detected });
  expect(weighed.items).toHaveLength(2);
  expect(weighed.items[0]).toMatchObject({ amount: { grams: 110, measured: true }, macros: { carbs: { min: 15.1, max: 15.1 } } });
  const both = await estimateMeal(connection.db, { note: '110 г сирники і млинці', detected });
  expect(both.items.map(item => item.name)).toEqual(['сирники', 'Pancakes', 'Banana']);

  const origin = 'https://resalecommunity.store';
  const ownerKey = 'e'.repeat(64);
  const app = createApp(connection.db, undefined, createHash('sha256').update(ownerKey).digest('hex'));
  const login = await app.request('/personal/login', {
    method: 'POST', headers: { Origin: origin }, body: new URLSearchParams({ key: ownerKey }),
  });
  const cookie = login.headers.get('Set-Cookie')!.split(';')[0]!;
  const item = (name: string, Cookie: string) => app.request('/personal/api/meal-estimate/item', {
    method: 'POST', headers: { Origin: origin, Cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, grams: 110, measured: true }),
  });
  expect((await item('Сирники', '')).status).toBe(401);
  const corrected = await item('Сирники', cookie);
  expect(corrected.status).toBe(200);
  const correctedItem = await corrected.json();
  expect(correctedItem).toMatchObject({ name: 'Сирники', macros: { carbs: { min: 15.1, max: 15.1 } } });
  const custom = await (await item('Unrecognized homemade dish', cookie)).json();
  expect(custom.macros).toEqual({ kcal: null, carbs: null, protein: null, fat: null });

  const saved = await fuel.logFood('pwa', { idempotency_key: 'wrong-dish', entries: [
    freeEntry({ free_text: 'Pancakes', macros: guessed.items[0]!.macros }),
  ] });
  const entry = await fuel.correctEntry('pwa', { entry_id: saved.entries[0]!.id, changes: {
    free_text: correctedItem.name, grams: correctedItem.amount.grams, macros: correctedItem.macros, basis: correctedItem.basis,
  } });
  expect(entry).toMatchObject({ free_text: 'Сирники', effective_grams: 110, macros: { carbs: { min: 15.1, max: 15.1 } } });
  const active = (await fuel.getDay({ date })).slots.flatMap(slot => slot.entries);
  expect(active.map(row => row.display_name)).toEqual(['Сирники']);
});

it('honors a trailing gram correction and keeps sides separate', async () => {
  const observe = vi.fn(async () => [{ food: 'Pancakes', grams: 330 }, { food: 'Honey', grams: 225 }]);
  const meal = await estimateMeal(connection.db, { note: '350g сирники + 225g honey\n25*', observe });
  expect(observe).toHaveBeenCalledWith('350g сирники + 25g honey');
  expect(meal.items).toMatchObject([
    { amount: { grams: 350, measured: true }, basis: 'cooked' },
    { name: 'honey', amount: { grams: 25, measured: true }, macros: { carbs: { min: 20.6, max: 20.6 } } },
  ]);
});

it('keeps ranges for mixed dishes and preserves weighed quantities and preparation basis', async () => {
  const estimates = parseChatEstimate(JSON.stringify({ items: [
    { food: 'Spartak cake', grams: 80, basis: 'cooked', portion: { min: 60, max: 100 },
      nutrition: { kcal: { min: 230, max: 310 }, protein: null, carbs: { min: 30, max: 40 }, fat: null },
      assumption: 'Typical layered chocolate cake' },
    { food: 'beef patty', grams: 130, basis: 'raw', portion: null, nutrition: null, assumption: null },
    { food: 'Chicken satay with glaze', grams: 100, basis: 'cooked', portion: { min: 86, max: 118 },
      nutrition: { kcal: { min: 161, max: 242 }, protein: null, carbs: { min: 3, max: 9 }, fat: null },
      assumption: 'Glaze included' },
  ] }))!;
  const meal = await estimateMeal(connection.db, { note: '72g Spartak, 130g raw beef patty, around 100g chicken satay', detected: estimates });
  expect(meal.items).toMatchObject([
    { name: 'Spartak cake', basis: 'cooked', amount: { grams: 72, measured: true },
      source: 'estimate', macros: { carbs: { min: 27, max: 36 }, protein: null }, assumption: 'Typical layered chocolate cake' },
    { name: 'raw beef patty', basis: 'raw', amount: { grams: 130, measured: true }, source: 'reference' },
    { name: 'Chicken satay with glaze', basis: 'cooked', amount: { grams: 100, min: 86, max: 118, measured: false },
      source: 'estimate', macros: { carbs: { min: 3, max: 9 } } },
  ]);
});

it('keeps asymmetric model estimates through logging, editing, and diary totals', async () => {
  const nutrition = {
    kcal: { min: 500, max: 750, estimate: 560 }, protein: { min: 15, max: 30, estimate: 24 },
    carbs: { min: 50, max: 85, estimate: 56 }, fat: { min: 10, max: 30, estimate: 16 },
  };
  const detected = parseChatEstimate(JSON.stringify({ items: [{ food: 'Prepared sushi roll', grams: 300, nutrition }] }))!;
  const preview = await estimateMeal(connection.db, { note: '', detected });
  expect(preview.items[0]?.macros).toEqual(nutrition);
  const saved = await fuel.logFood('pwa', { idempotency_key: 'most-likely-portion', entries: [
    freeEntry({ free_text: 'Prepared sushi roll', grams: 300, macros: preview.items[0]!.macros }),
    freeEntry({ free_text: 'Legacy range', macros: { ...estimate, carbs: { min: 8, max: 12 }, fat: null } }),
  ] });
  expect(saved.entries[0]?.macros).toEqual(nutrition);
  const day = await fuel.getDay({ date });
  expect(day.totals.carbs).toEqual({ min: 58, max: 97, midpoint: 77.5, estimate: 66 });
  expect(day.totals.fat).toMatchObject({ known_subtotal: { min: 10, max: 30, midpoint: 20, estimate: 16 } });
  const corrected = await fuel.correctEntry('pwa', { entry_id: saved.entries[0]!.id, changes: { grams: 150 } });
  expect(corrected.macros).toEqual({
    kcal: { min: 250, max: 375, estimate: 280 }, protein: { min: 7.5, max: 15, estimate: 12 },
    carbs: { min: 25, max: 42.5, estimate: 28 }, fat: { min: 5, max: 15, estimate: 8 },
  });
  expect((await fuel.getDay({ date })).totals.carbs).toEqual({ min: 33, max: 54.5, midpoint: 43.75, estimate: 38 });
});

it('imports an estimate from a subscription chat for review without calling an external provider', async () => {
  const origin = 'https://resalecommunity.store';
  const ownerKey = 'c'.repeat(64);
  const app = createApp(connection.db, undefined, createHash('sha256').update(ownerKey).digest('hex'));
  const signIn = await app.request('/personal/login', {
    method: 'POST', headers: { Origin: origin }, body: new URLSearchParams({ key: ownerKey }),
  });
  const cookie = signIn.headers.get('Set-Cookie')!.split(';')[0]!;
  const api = '/personal/api';
  const headers = { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' };
  const importEstimate = (result: string, requestHeaders = headers) => app.request(api + '/meal-estimate/import', {
    method: 'POST', headers: requestHeaders, body: JSON.stringify({ result, note: '150 g cooked pasta' }),
  });
  const output = JSON.stringify({ items: [{ food: 'Cooked pasta', grams: 20 }, { food: 'Banana', grams: 100 }] });
  const transport = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', transport);
  try {
    expect((await importEstimate(output, { ...headers, Cookie: '' })).status).toBe(401);
    expect((await importEstimate(output, { ...headers, Origin: 'https://other.example' })).status).toBe(403);
    expect((await importEstimate('Pasta and banana with dinner.')).status).toBe(400);
    expect((await importEstimate('{"items":[{"food":"toast","grams":-1}]}')).status).toBe(400);
    const fence = String.fromCharCode(96).repeat(3);
    for (const result of [output, fence + 'json\n' + output + '\n' + fence]) {
      const response = await importEstimate(result);
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect((await response.json()).items).toMatchObject([
        { amount: { measured: true, grams: 150 }, macros: { carbs: { min: 46.29, max: 46.29 } } },
        { name: 'Banana', amount: { measured: false, grams: 100 } },
      ]);
    }
    const empty = await app.request(api + '/meal-estimate/import', {
      method: 'POST', headers, body: JSON.stringify({ result: '{"items":[]}' }),
    });
    expect(empty.status).toBe(422);
    expect(await connection.db.select().from(foodEntries)).toHaveLength(0);

    const legacy = await app.request(api + '/meal-ai', { headers });
    expect((await legacy.json()).providers.map((provider: { id: string }) => provider.id)).toEqual(['local']);
    const auto = await app.request(api + '/meal-ai/automation', { headers });
    expect((await auto.json()).default).toEqual({ provider: 'local', model: 'qwen3.5-0.8b', effort: 'standard' });
    expect((await app.request(api + '/meal-ai/key', { method: 'POST', headers })).status).toBe(404);
    const form = new FormData();
    form.set('note', 'Banana');
    form.set('provider', 'openai');
    expect((await app.request(api + '/meal-estimate', { method: 'POST', headers: { Origin: origin, Cookie: cookie }, body: form })).status).toBe(400);
    expect(transport).not.toHaveBeenCalled();
    form.set('provider', 'local');
    form.set('model', 'qwen3.5-0.8b');
    form.set('effort', 'detailed');
    transport.mockResolvedValueOnce(Response.json({ choices: [{ message: { content: output } }] }));
    const automatic = await app.request(api + '/meal-estimate', { method: 'POST', headers: { Origin: origin, Cookie: cookie }, body: form });
    expect(automatic.status).toBe(200);
    expect(transport.mock.calls[0]![0]).toBe('http://127.0.0.1:8814/v1/chat/completions');
    expect(JSON.parse(String(transport.mock.calls[0]![1]?.body)).max_tokens).toBe(290);
  } finally {
    vi.unstubAllGlobals();
  }
});

function freeEntry(changes: Partial<FoodEntryInput> = {}): FoodEntryInput {
  return {
    date, slot: 'lunch', free_text: 'Test meal', grams: 100, macros: estimate,
    status: 'eaten', confidence: 'photo_estimate', ...changes,
  };
}

async function bread() {
  return fuel.upsertFood('pwa', {
    name: 'Хліб', basis: 'as_sold', macros_per_100g: nutrition, source: 'label', label_confirmed: true,
    aliases: ['Bread'], unit_name: 'slice', unit_grams: 20,
  });
}

describe('food diary on PostgreSQL', () => {
  it('uses isolated recorded CGM samples for a timed meal and ignores Clarity metadata', async () => {
    const { entries: [meal] } = await fuel.logFood('pwa', {
      idempotency_key: 'timed-lunch', entries: [freeEntry({ eaten_at: '2026-11-18T10:00:00Z' })],
    });
    const timestamp = Date.parse('2026-11-18T10:00:00Z');
    const samples = Array.from({ length: 63 }, (_, i) => {
      const time = new Date(timestamp + (i - 3) * 300_000).toISOString().slice(0, 19);
      const value = i <= 3 ? 100 : i <= 30 ? 100 + i : 120;
      return `${time},EGV,${value}`;
    });
    const csv = ['Timestamp (YYYY-MM-DDThh:mm:ss),Event Type,Glucose Value (mg/dL)', ',Name,', ...samples, '2026-10-25T03:10:00,EGV,111', '2026-11-18T11:00:00,EGV,High'].join('\n');
    const parsed = parseClarity(csv, 'UTC');
    expect(parsed.ignored).toBe(1);
    expect(parsed.unreadable).toBe(1);
    expect(() => parseClarity('Timestamp (YYYY-MM-DDThh:mm:ss),Event Type,Glucose Value (mg/dL)\n2026-10-25T03:10:00,EGV,111', 'Europe/Kyiv')).toThrow();
    expect((await importPersonalGlucose(connection.db, parsed.values)).inserted).toBe(64);
    expect((await importPersonalGlucose(connection.db, parsed.values)).duplicates).toBe(64);
    const response = glucoseTools.get_meal_response.outputSchema.parse(await callGlucoseTool(connection.db, 'get_meal_response', { entry_id: meal!.id }));
    expect(response).toMatchObject({ unit: 'mmol/L', n: 48, coverage_pct: 100, baseline: 5.5, peak: 7.2, minutes_to_peak: 135, warnings: [] });
    const day = glucoseTools.get_glucose.outputSchema.parse(await callGlucoseTool(connection.db, 'get_glucose', { start: date, end: date }));
    expect(day.summary.n).toBe(63);
    const sandbox = glucoseTools.get_glucose.outputSchema.parse(await callGlucoseTool(connection.db, 'get_glucose', { start: date, end: date, dataset: 'sandbox' }));
    expect(sandbox.summary.n).toBe(0);
  });

  it('exchanges mocked Dexcom credentials, persists them encrypted, and isolates simulated data', async () => {
    const transport: typeof fetch = async (input, options) => {
      const url = new URL(String(input));
      expect(url.origin).toBe('https://sandbox-api.dexcom.com');
      if (url.pathname.endsWith('/token')) {
        expect(options?.body).toBeInstanceOf(URLSearchParams);
        return Response.json({ access_token: 'synthetic-access', refresh_token: 'synthetic-refresh', expires_in: 7200 });
      }
      expect(new Headers(options?.headers).get('Authorization')).toBe('Bearer synthetic-access');
      if (url.pathname.endsWith('/dataRange')) return Response.json({
        egvs: { start: { systemTime: '2026-10-01T00:00:00' }, end: { systemTime: '2026-10-02T12:00:00' } },
      });
      expect(url.pathname).toBe('/v3/users/self/egvs');
      return Response.json({ userId: 'synthetic-g7', records: [
        { systemTime: '2026-10-02T08:00:00Z', value: 95, unit: 'mg/dL', rateUnit: 'mg/dL/min', trendRate: 0, trend: 'flat' },
        { systemTime: '2026-10-02T08:05:00Z', value: 39, unit: 'mg/dL', status: 'low' },
      ] });
    };
    const dexcom = createDexcom(connection.db, { region: 'sandbox', id: 'synthetic', secret: 'synthetic', encryptionKey: '7'.repeat(64) }, transport);
    const start = new URL(dexcom.authorize('test-state'));
    expect(start.searchParams.get('scope')).toBe('offline_access');
    await dexcom.complete('synthetic-code');
    const [stored] = await connection.db.select().from(dexcomConnections);
    expect(stored?.credential).not.toContain('synthetic');
    expect(await dexcom.sync()).toEqual({ connected: true, inserted: 1 });
    expect(await dexcom.sync(7)).toEqual({ connected: true, inserted: 0 });
    const query = { start: '2026-10-02', end: '2026-10-02', include_points: true };
    const personal = glucoseTools.get_glucose.outputSchema.parse(await callGlucoseTool(connection.db, 'get_glucose', query));
    const sandbox = glucoseTools.get_glucose.outputSchema.parse(await callGlucoseTool(connection.db, 'get_glucose', { ...query, dataset: 'sandbox' }));
    expect(personal.points).toEqual([]);
    expect(sandbox.points).toEqual([{ ts: '2026-10-02T08:00:00.000Z', value: 5.3, source: 'dexcom_sandbox', trend: 'flat' }]);
  });

  it('undoes the latest correction or log while retaining audit history', async () => {
    const diary = createDiary(connection.db, () => new Date());
    const initial = { idempotency_key: 'initial', entries: [freeEntry()] };
    const { entries: [original] } = await diary.logFood('pwa', initial);
    const corrected = await diary.correctEntry('pwa', { entry_id: original!.id, changes: { grams: 50 } });
    const undo = { idempotency_key: 'undo-correction' };
    expect(await diary.undoLast('pwa', undo)).toEqual({ undone: true, entry_ids: [corrected.id] });
    expect(await diary.undoLast('pwa', undo)).toEqual({ undone: true, entry_ids: [corrected.id] });
    expect((await diary.getDay({ date })).slots[0]?.entries[0]?.id).toEqual(original!.id);
    expect((await diary.correctEntry('pwa', { entry_id: original!.id, changes: { grams: 70 } })).effective_grams).toEqual(70);
    const fresh = { idempotency_key: 'fresh', entries: [freeEntry({ slot: 'dinner' })] };
    const logged = await diary.logFood('pwa', fresh);
    expect(await diary.undoLast('pwa', { idempotency_key: 'undo-log' })).toEqual({ undone: true, entry_ids: [logged.entries[0]?.id] });
    expect(await diary.undoLast('pwa', { idempotency_key: 'again' })).toEqual({ undone: false, entry_ids: [] });
    await expect(diary.logFood('pwa', fresh)).rejects.toThrow(/undone/);
    expect((await diary.getDay({ date })).slots.map(({ slot }) => slot)).toEqual(['lunch']);
  });

  it('calculates labeled macros for grams and fractions of a package', async () => {
    const food = await bread();
    const { entries } = await fuel.logFood('claude', {
      idempotency_key: 'lunch', entries: [
        { date, slot: 'lunch', food_id: food.id, grams: 31, status: 'eaten', confidence: 'label_weighed' },
        {
          date, slot: 'lunch', food_id: food.id, portion_fraction: 0.8, portion_grams: 210,
          status: 'eaten', confidence: 'label_estimated_portion',
        },
        {
          date, slot: 'snack', food_id: food.id, portion_fraction: 0.5,
          status: 'eaten', confidence: 'label_estimated_portion',
        },
      ],
    });
    expect(entries.map((entry) => entry.effective_grams)).toEqual([31, 168, 10]);
    expect(entries.map((entry) => entry.macros.carbs?.min)).toEqual([12.4, 67.2, 4]);
    expect(entries[0]?.macros.kcal).toEqual({ min: 77.5, max: 77.5 });
    const day = await fuel.getDay({});
    expect(day.date).toBe(date);
    expect(day.totals.carbs).toEqual({ min: 83.6, max: 83.6, midpoint: 83.6 });
    expect(day.slots.find((slot) => slot.slot === 'lunch')?.totals.carbs.midpoint).toBe(79.6);
    expect(day.slots.find((slot) => slot.slot === 'snack')?.entries[0]?.macros.carbs?.min).toBe(4);
  });

  it('only totals active eaten and partially eaten rows, with ranges and midpoints', async () => {
    await fuel.logFood('claude', {
      idempotency_key: 'all-statuses',
      entries: [
        freeEntry(), freeEntry({ status: 'planned' }), freeEntry({ status: 'pending' }),
        freeEntry({ status: 'skipped' }), freeEntry({ status: 'partially_eaten', slot: 'dinner' }),
      ],
    });
    const day = await fuel.getDay({ date });
    expect(day.slots.flatMap(({ entries }) => entries)).toHaveLength(5);
    expect(day.totals.kcal).toEqual({ min: 200, max: 360, midpoint: 280 });
    expect(day.totals.carbs).toEqual({ min: 20, max: 40, midpoint: 30 });
    expect(day.slots.find((slot) => slot.slot === 'dinner')?.totals.carbs).toEqual({ min: 10, max: 20, midpoint: 15 });
    const range = await fuel.getRange({ start: '2026-11-17', end: date });
    expect(range.days.map((day) => day.date)).toEqual(['2026-11-17', date]);
    expect(range.days[0]?.totals.carbs.midpoint).toBe(0);
    expect(range.totals).toEqual(day.totals);
  });

  it('keeps the correction chain, including when a correction moves to a different day', async () => {
    const { entries: [original] } = await fuel.logFood('claude', { idempotency_key: 'bread', entries: [freeEntry()] });
    const first = await fuel.correctEntry('chatgpt', { entry_id: original!.id, changes: { grams: 50 } });
    const second = await fuel.correctEntry('pwa', {
      entry_id: first.id, changes: { date: '2026-11-19', grams: 25 },
    });
    expect(first.supersedes_id).toBe(original!.id);
    expect(second.supersedes_id).toBe(first.id);
    expect(second.macros.carbs).toEqual({ min: 2.5, max: 5 });
    expect((await fuel.getDay({ date })).totals.kcal.midpoint).toBe(0);
    expect((await fuel.getDay({ date: second.date })).totals.carbs.midpoint).toBe(3.75);
    expect(await connection.db.select().from(foodEntries)).toHaveLength(3);
    await expect(fuel.correctEntry('pwa', { entry_id: original!.id, changes: { grams: 25 } })).rejects.toMatchObject({ code: 'conflict' });
  });

  it('progresses pending rows to eaten, skipped, or the fraction actually eaten', async () => {
    const { entries: [first, second, third] } = await fuel.logFood('claude', {
      idempotency_key: 'pending', entries: [
        freeEntry({ status: 'pending' }), freeEntry({ status: 'pending' }),
        freeEntry({ status: 'pending', grams: null, portion_fraction: 0.8, portion_grams: 210 }),
      ],
    });
    expect((await fuel.getDay({ date })).totals.carbs.midpoint).toBe(0);
    await fuel.setEntryStatus('pwa', { entry_id: first!.id, status: 'eaten' });
    await fuel.setEntryStatus('pwa', { entry_id: second!.id, status: 'skipped' });
    const partial = await fuel.setEntryStatus('pwa', { entry_id: third!.id, status: 'partially_eaten', portion_fraction: 0.5 });
    expect(partial.effective_grams).toBe(84);
    expect(partial.macros.carbs).toEqual({ min: 5, max: 10 });
    expect((await fuel.getDay({ date })).totals.carbs).toEqual({ min: 15, max: 30, midpoint: 22.5 });
  });

  it('computes recipes from ingredients and requires an explicit cooked yield for grams', async () => {
    const raw = await fuel.upsertFood('import', { name: 'Test grain', basis: 'dry', source: 'estimate', macros_per_100g: nutrition });
    const base = { name: 'Grain bowl', ingredients: [{ food_id: raw.id, grams: 100, basis: 'dry' }] } as const;
    await expect(fuel.upsertRecipe('pwa', {
      ...base, ingredients: [{ ...base.ingredients[0], basis: 'cooked' }],
    })).rejects.toMatchObject({ code: 'invalid_input' });
    const recipe = await fuel.upsertRecipe('pwa', { ...base, ingredients: [...base.ingredients] });
    expect((await fuel.getRecipe({ recipe_id: recipe.id })).macros_per_batch).toEqual(nutrition);
    const meal = { date, recipe_id: recipe.id, slot: 'lunch', status: 'eaten', confidence: 'label_weighed' } as const;
    await expect(fuel.logFood('pwa', { idempotency_key: 'grams', entries: [{ ...meal, grams: 50 }] })).rejects.toMatchObject({ code: 'invalid_input' });
    const fraction = await fuel.logFood('pwa', { idempotency_key: 'half', entries: [{ ...meal, portion_fraction: 0.5 }] });
    expect(fraction.entries[0]?.macros.carbs?.min).toBe(20);
    const withYield = await fuel.upsertRecipe('pwa', { ...base, ingredients: [...base.ingredients], id: recipe.id, cooked_yield_g: 250 });
    expect(withYield.version).toBe(2);
    const grams = await fuel.logFood('pwa', { idempotency_key: 'grams', entries: [{ ...meal, grams: 50, basis: 'cooked' }] });
    expect(grams.entries[0]?.macros.carbs?.min).toBe(8);
    await expect(fuel.logFood('pwa', { idempotency_key: 'raw', entries: [{ ...meal, grams: 50, basis: 'raw' }] })).rejects.toMatchObject({ code: 'invalid_input' });
  });

  it('rejects a mismatched catalog basis and rolls back the entire batch', async () => {
    const food = await bread();
    const bad = {
      date, slot: 'lunch', food_id: food.id, grams: 100, basis: 'cooked', confidence: 'label_weighed', status: 'eaten',
    } as const;
    await expect(fuel.logFood('pwa', { idempotency_key: 'batch', entries: [freeEntry(), bad] })).rejects.toMatchObject({ code: 'invalid_input' });
    expect(await connection.db.select().from(foodEntries)).toHaveLength(0);
    expect((await connection.db.select().from(events)).map((event) => event.tool)).toEqual(['upsert_food']);
    await expect(fuel.logFood('pwa', { idempotency_key: 'batch', entries: [freeEntry()] })).resolves.toMatchObject({ replayed: false });
  });

  it('deduplicates concurrent retries across clients and rejects conflicting reuse of a key', async () => {
    const input = { idempotency_key: 'shared-meal-key', entries: [freeEntry()] };
    const [a, b] = await Promise.all([fuel.logFood('claude', input), fuel.logFood('chatgpt', input)]);
    expect([a.replayed, b.replayed].sort()).toEqual([false, true]);
    expect(a.entries[0]?.id).toBe(b.entries[0]?.id);
    expect(await connection.db.select().from(events)).toHaveLength(1);
    await expect(fuel.logFood('chatgpt', { ...input, entries: [freeEntry({ grams: 120 })] })).rejects.toMatchObject({ code: 'conflict' });
    expect((await fuel.getDay({ date })).totals.carbs.midpoint).toBe(15);
  });

  it('keeps one correction when two clients try to supersede the same entry', async () => {
    const { entries: [entry] } = await fuel.logFood('claude', { idempotency_key: 'shared-correction', entries: [freeEntry()] });
    const responses = await Promise.allSettled([
      fuel.correctEntry('claude', { entry_id: entry!.id, changes: { grams: 80 } }),
      fuel.correctEntry('chatgpt', { entry_id: entry!.id, changes: { grams: 70 } }),
    ]);
    const rejected = responses.filter((response) => response.status === 'rejected');
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toMatchObject({ code: 'conflict' });
    expect(await connection.db.select().from(foodEntries)).toHaveLength(2);
    expect(await connection.db.select().from(events)).toHaveLength(2);
  });

  it('warns about a near duplicate across clients with different keys', async () => {
    const a = await fuel.logFood('claude', { idempotency_key: 'a', entries: [freeEntry()] });
    const b = await fuel.logFood('chatgpt', { idempotency_key: 'b', entries: [freeEntry({ grams: 109 })] });
    expect(b.duplicate_warnings).toEqual([{ entry_id: b.entries[0]?.id, similar_entry_id: a.entries[0]?.id }]);
    const retry = await fuel.logFood('pwa', { idempotency_key: 'b', entries: [freeEntry({ grams: 109 })] });
    expect(retry.duplicate_warnings).toEqual(b.duplicate_warnings);
    expect((await fuel.getDay({ date })).totals.carbs.midpoint).toBe(30);
  });

  it('accepts JSON preferences and reports health with real migrations applied', async () => {
    await fuel.setPreference('pwa', { key: 'display_unit', value: 'g' });
    await fuel.setPreference('chatgpt', { key: 'display_unit', value: null });
    expect(await fuel.getProfile()).toEqual({ display_unit: null });
    const response = await createApp(connection.db).request('/health');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok' });
  });

  it('shares dummy entries across the MCP and REST adapters using a separate database', async () => {
    const claude = randomUUID();
    const chatgpt = randomUUID();
    const digest = (token: string) => createHash('sha256').update(token).digest('hex');
    const app = createApp(connection.db, { db: spikeConnection.db, claudeHash: digest(claude), chatgptHash: digest(chatgpt) });
    const port = await getPort();
    const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
      const listener = serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, () => resolve(listener));
    });
    const base = `http://127.0.0.1:${port}/test`;
    const mcp = new Client({ name: 'fuel-test', version: '1.0' });
    const api = (tool: string, args: unknown) => fetch(`${base}/api/${tool}`, {
      method: 'POST', headers: { Authorization: `Bearer ${chatgpt}`, 'Content-Type': 'application/json' }, body: JSON.stringify(args),
    });
    try {
      expect((await fetch(`${base}/api/tools`)).status).toBe(401);
      expect((await fetch(`${base}/mcp`, { headers: { Authorization: `Bearer ${chatgpt}` } })).status).toBe(401);
      await mcp.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${claude}` } },
      }));
      expect((await mcp.listTools()).tools.map(({ name }) => name).sort()).toEqual(Object.keys(spikeTools).sort());
      expect((await mcp.callTool({ name: 'get_context', arguments: {} })).isError).toBeUndefined();
      const arguments_ = { idempotency_key: 'connector-demo', entries: [freeEntry({ free_text: 'Test oats' })] };
      expect((await mcp.callTool({ name: 'log_food', arguments: arguments_ })).structuredContent).toMatchObject({
        entries: [{ free_text: 'Test oats', created_by_client: 'claude' }],
      });
      const read = await api('get_day', { date });
      expect(read.status).toBe(200);
      expect(await read.json()).toMatchObject({ totals: { carbs: { midpoint: 15 } } });
      const retry = await api('log_food', arguments_);
      expect(await retry.json()).toMatchObject({ replayed: true });
      const write = await api('log_food', { idempotency_key: 'bridge-demo', entries: [freeEntry({ free_text: 'Test bread' })] });
      expect(await write.json()).toMatchObject({ entries: [{ created_by_client: 'chatgpt-gpt' }] });
      expect((await mcp.callTool({ name: 'get_day', arguments: { date } })).structuredContent)
        .toMatchObject({ totals: { carbs: { midpoint: 30 } } });
      expect((await api('log_food', { ...arguments_, entries: [freeEntry({ free_text: 'Private sample' })] })).status).toBe(400);
      expect(await connection.db.select().from(foodEntries)).toHaveLength(0);
    } finally {
      await mcp.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('supports the full food workflow through the MCP client', async () => {
    const claude = randomUUID();
    const digest = (token: string) => createHash('sha256').update(token).digest('hex');
    const app = createApp(connection.db, { db: spikeConnection.db, claudeHash: digest(claude), chatgptHash: digest(randomUUID()) });
    const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
      const listener = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve(listener));
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing HTTP test server port.');
    const mcp = new Client({ name: 'fuel-food-workflow', version: '1.0' });
    const called = new Set<string>();
    async function tool<Name extends SpikeTool>(name: Name, args: Record<string, unknown>) {
      const result = await mcp.callTool({ name, arguments: args });
      expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
      called.add(name);
      return spikeTools[name].outputSchema.parse(result.structuredContent) as output<(typeof spikeTools)[Name]['outputSchema']>;
    }

    try {
      await mcp.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${address.port}/test/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${claude}` } },
      }));
      const discovery = await mcp.listTools();
      expect(discovery.tools.find(({ name }) => name === 'grocery_list')?.inputSchema.properties)
        .toHaveProperty('operation');
      expect((await tool('get_context', {}))).toHaveProperty('profile', {});

      const savedFood = await tool('upsert_food', {
        name: 'Test сирники', basis: 'as_sold', macros_per_100g: nutrition, source: 'estimate', aliases: ['syrnyky'],
      });
      for (const query of ['сирнки', 'syrnyky']) {
        expect((await tool('search_foods', { query })).foods[0]?.id).toBe(savedFood.id);
      }
      const savedRecipe = await tool('upsert_recipe', {
        name: 'Test breakfast', ingredients: [{ food_id: savedFood.id, grams: 100, basis: 'as_sold' }], cooked_yield_g: 80,
      });
      expect((await tool('get_recipe', { recipe_id: savedRecipe.id })).macros_per_batch.carbs).toBe(40);

      const log = await tool('log_food', {
        idempotency_key: 'food-workflow', entries: [{ date, slot: 'breakfast', recipe_id: savedRecipe.id, grams: 40, status: 'pending', confidence: 'guess' }],
      });
      expect((await tool('get_context', {})).pending.some(({ id }) => id === log.entries[0]?.id)).toBe(true);
      const eaten = await tool('set_entry_status', { entry_id: log.entries[0]?.id, status: 'eaten' });
      expect((await tool('correct_entry', { entry_id: eaten.id, changes: { grams: 20 } })).macros.carbs?.min).toBe(10);
      await tool('day_note', { date, note: 'Test entry checked.' });
      const day = await tool('get_day', { date });
      expect(day.note).toBe('Test entry checked.');
      expect(day.slots[0]?.entries[0]?.display_name).toBe('Test breakfast');
      expect(day.totals.carbs.midpoint).toBe(10);
      expect((await tool('get_range', { start: date, end: '2026-11-19' })).days[0]?.note).toBe(day.note);
      await tool('day_note', { date, note: null });
      expect((await tool('day_note', { date })).note).toBeNull();

      const added = await tool('plan_meals', { operation: { action: 'add', items: [{ date, slot: 'dinner', recipe_id: savedRecipe.id, grams: 40 }] } });
      expect((await tool('get_plan', { start: date })).items).toHaveLength(1);
      await tool('plan_meals', { operation: { action: 'move', id: added.items[0]?.id, date: '2026-11-19' } });
      expect((await tool('get_plan', { start: date })).items).toHaveLength(0);
      expect((await tool('get_plan', { start: '2026-11-19' })).items[0]?.display_name).toBe('Test breakfast');
      const removed = await tool('plan_meals', { operation: { action: 'remove', id: added.items[0]?.id } });
      expect(removed.removed_id).toBe(added.items[0]?.id);
      expect((await tool('get_day', { date })).totals.carbs.midpoint).toBe(10);

      const list = await tool('grocery_list', { operation: { action: 'create', name: 'Test shopping', budget_uah: 129.99 } });
      const listId = list.list?.id;
      const shopping = await tool('grocery_list', { operation: { action: 'add', list_id: listId, items: [
        { food_id: savedFood.id, qty: 2, price_uah: 3.29 }, { free_text: 'Test fruit', qty: 1 },
      ] } });
      expect(shopping.list).toMatchObject({ priced_total_uah: 3.29, remaining_budget_uah: 126.7, unpriced_items: 1 });
      const itemId = shopping.list?.items.find(({ food_id }) => food_id === savedFood.id)?.id;
      await tool('grocery_list', { operation: { action: 'set_status', list_id: listId, item_id: itemId, status: 'bought' } });
      expect((await tool('grocery_list', { operation: { action: 'read', list_id: listId } })).list?.items)
        .toContainEqual(expect.objectContaining({ id: itemId, status: 'bought' }));
      expect((await tool('grocery_list', { operation: { action: 'list' } })).lists.some(({ id }) => id === listId)).toBe(true);

      await tool('handoff_note', { note: 'Test grocery run done.' });
      await tool('set_preference', { key: 'test_logging_rules', value: ['show carbs per meal'] });
      const context = await tool('get_context', {});
      expect(context.profile.test_logging_rules).toEqual(['show carbs per meal']);
      expect(context.handoff.note).toBe((await tool('handoff_note', {})).note);
      expect([...called].sort()).toEqual(Object.keys(spikeTools).sort());
    } finally {
      await mcp.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('requires private owner approval and completes Claude OAuth with PKCE', async () => {
    const bridge = randomUUID();
    const digest = (token: string) => createHash('sha256').update(token).digest('hex');
    const approvalUrl = 'https://fuel-connector.example/claude-approval';
    const app = createApp(connection.db, { db: spikeConnection.db, claudeHash: digest(randomUUID()), chatgptHash: digest(bridge), approvalUrl });
    const oauth = '/test/oauth';
    const callback = 'https://claude.ai/api/mcp/auth_callback';
    const resource = 'https://resalecommunity.store/fuel-test/mcp';
    const json = (payload: unknown, auth?: string) => ({ method: 'POST', body: JSON.stringify(payload), headers: {
      'Content-Type': 'application/json', ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
    } });
    const anonymous = await app.request('/test/mcp');
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get('WWW-Authenticate')).toContain('oauth-protected-resource/fuel-test/mcp');
    expect(await (await app.request(`${oauth}/resource-metadata`)).json()).toMatchObject({ resource });
    expect((await app.request(`${oauth}/register`, json({ redirect_uris: ['https://example.org'] }))).status).toBe(400);
    const registration = await app.request(`${oauth}/register`, json({ redirect_uris: [callback], token_endpoint_auth_method: 'none' }));
    expect(registration.status).toBe(201);
    const { client_id } = await registration.json();
    const code_verifier = 'x'.repeat(43);
    const params = new URLSearchParams({
      client_id, redirect_uri: callback, response_type: 'code',
      code_challenge: createHash('sha256').update(code_verifier).digest('base64url'),
      code_challenge_method: 'S256', state: 'test-state', resource,
    });
    const start = await app.request(`${oauth}/authorize?${params}`);
    expect(start.status).toBe(303);
    const approval = new URL(start.headers.get('Location')!);
    expect(approval.origin).toBe(new URL(approvalUrl).origin);
    const request = approval.searchParams.get('request');
    const cookie = start.headers.get('Set-Cookie')!.split(';')[0]!;
    const resume = `${oauth}/complete?request=${request}`;
    expect((await app.request(`${oauth}/approve`, json({ request }))).status).toBe(401);
    expect((await app.request(resume, { headers: { Cookie: cookie } })).status).toBe(410);
    expect((await app.request(`${oauth}/approve`, json({ request }, bridge))).status).toBe(200);
    expect((await app.request(resume)).status).toBe(400);
    const completed = await app.request(resume, { headers: { Cookie: cookie } });
    expect(completed.status).toBe(303);
    const redirect = new URL(completed.headers.get('Location')!);
    expect(redirect.searchParams.get('state')).toBe('test-state');
    const code = redirect.searchParams.get('code')!;
    const token = (params: Record<string, string>) => app.request(`${oauth}/token`, { method: 'POST', body: new URLSearchParams({ client_id, ...params }) });
    const grant = { grant_type: 'authorization_code', code, code_verifier, redirect_uri: callback, resource };
    expect((await token({ ...grant, code_verifier: 'z'.repeat(43) })).status).toBe(400);
    const exchanged = await token(grant);
    expect(exchanged.status).toBe(200);
    const { access_token, refresh_token } = await exchanged.json();
    expect((await token(grant)).status).toBe(400);
    const list = (bearer: string) => app.request('/test/mcp', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }), headers: {
      Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
    } });
    expect(await (await list(access_token)).json()).toMatchObject({ result: { tools: expect.arrayContaining([expect.objectContaining({ name: 'get_day' })]) } });
    const rotated = await token({ grant_type: 'refresh_token', refresh_token, resource });
    expect(rotated.status).toBe(200);
    expect((await list(access_token)).status).toBe(401);
    expect((await token({ grant_type: 'refresh_token', refresh_token })).status).toBe(400);
  });

  it('keeps unknown nutrients out of totals and shows known subtotals separately', async () => {
    await fuel.logFood('import', { idempotency_key: 'partial-history', entries: [
      freeEntry({ macros: { ...estimate, fat: null, carbs: { min: 10, max: 20 } } }), freeEntry(),
    ] });
    const day = await fuel.getDay({ date });
    expect(day.totals.carbs).toMatchObject({ min: 20, max: 40 });
    expect(day.totals.fat).toEqual({ min: null, max: null, midpoint: null, missing_entries: 1, known_subtotal: { min: 2, max: 6, midpoint: 4 } });
  });

  it('gates the personal diary with a revocable owner session and rejects cross-origin writes', async () => {
    const key = createHash('sha256').update(randomUUID()).digest('hex');
    const hash = createHash('sha256').update(key).digest('hex');
    const app = createApp(connection.db, undefined, hash);
    const prefix = '/personal';
    const origin = 'https://resalecommunity.store';
    const home = await app.request(`${prefix}/`);
    const formAction = home.headers.get('Content-Security-Policy')?.split('; ').find(rule => rule.startsWith('form-action '));
    expect(formAction?.split(' ')).toEqual(expect.arrayContaining([
      'https://sandbox-api.dexcom.com',
      'https://developer-api-prod-us.platform.dexcomdev.com',
      'https://developer.dexcom.com',
    ]));
    expect((await app.request(`${prefix}/api/tools`)).status).toBe(401);
    const challenge = await app.request(`${prefix}/mcp`);
    expect(challenge.headers.get('WWW-Authenticate')).toContain('fuel-private/mcp');
    const login = await app.request(`${prefix}/login`, { method: 'POST', headers: { Origin: origin }, body: new URLSearchParams({ key }) });
    expect(login.status).toBe(303);
    const cookie = login.headers.get('Set-Cookie')!;
    expect(cookie).toContain('HttpOnly');
    const header = cookie.split(';')[0]!;
    const spec = await app.request(`${prefix}/api/openapi.json`, { headers: { Cookie: header } });
    expect((await spec.json()).openapi).toBe('3.1.0');
    const write = await app.request(`${prefix}/api/set_preference`, {
      method: 'POST', headers: { Cookie: header, Origin: 'https://different.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'logging_rules', value: 'example' }),
    });
    expect(write.status).toBe(403);
    const logout = await app.request(`${prefix}/logout`, { method: 'POST', headers: { Origin: origin, Cookie: header } });
    expect(logout.status).toBe(303);
    expect((await app.request(`${prefix}/api/tools`, { headers: { Cookie: header } })).status).toBe(401);
  });

  it('uses a password-only owner screen and persists throttling across process restarts', async () => {
    const key = 'a'.repeat(64);
    const pepper = createHash('sha256').update(key).digest('hex');
    const salt = Buffer.alloc(16, 7);
    const password = '481652';
    const digest = scryptSync(`${password}:${pepper}`, salt, 32);
    const login = (app: ReturnType<typeof createApp>, key: string) => app.request('/personal/login', {
      method: 'POST', headers: { Origin: 'https://resalecommunity.store' }, body: new URLSearchParams({ key }),
    });
    const previousApp = createApp(connection.db, undefined, pepper);
    const earlier = (await login(previousApp, key)).headers.get('Set-Cookie')!.split(';')[0]!;
    vi.stubEnv('FUEL_OWNER_PASSWORD_HASH', `${salt.toString('hex')}:${digest.toString('hex')}`);
    try {
      const app = createApp(connection.db, undefined, pepper);
      const page = await (await app.request('/personal/unlock')).text();
      expect(page).toContain('inputmode="numeric"');
      expect(page).not.toContain('Fuel access key');
      expect((await app.request('/personal/api/session', { headers: { Cookie: earlier } })).status).toBe(401);
      expect((await app.request('/personal/download/android')).status).toBe(401);
      expect((await login(app, key)).status).toBe(401);
      const opened = await login(app, password);
      expect(opened.status).toBe(303);
      expect(opened.headers.get('Set-Cookie')).toContain('Max-Age=1209600');
      const cookie = opened.headers.get('Set-Cookie')!.split(';')[0]!;
      expect((await app.request('/personal/api/session', { headers: { Cookie: cookie } })).status).toBe(200);
      for (let attempt = 0; attempt < 4; attempt++) expect((await login(app, '627411')).status).toBe(401);
      const throttled = await login(app, '627411');
      expect(throttled.status).toBe(429);
      expect(Number(throttled.headers.get('Retry-After'))).toBeGreaterThan(0);
      const restart = createApp(connection.db, undefined, pepper);
      expect((await login(restart, password)).status).toBe(429);
      expect((await restart.request('/personal/api/session', { headers: { Cookie: cookie } })).status).toBe(200);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('advances the training rotation and keeps the workout version and last logged sets', async () => {
    const training = createTraining(connection.db, () => new Date('2026-11-18T15:00:00Z'));
    const exercise = await training.upsertExercise('pwa', { name: 'Test row', equipment: 'cable' });
    const prescription = { exercise_id: exercise.id, sets: 2, rep_min: 8, rep_max: 12 };
    const a = await training.updateTemplate('pwa', { code: 'A', exercises: [prescription] });
    const b = await training.updateTemplate('pwa', { code: 'B', exercises: [prescription] });
    expect((await training.getNextWorkout()).next).toBe('A');
    const input = { idempotency_key: 'test-rotation', template_id: a.id, date, status: 'done',
      sets: [{ exercise_id: exercise.id, set_no: 1, reps: 9, weight_kg: 25 }] };
    expect((await training.logWorkout('pwa', input)).session.template_id).toBe(a.id);
    expect((await training.logWorkout('claude', input)).replayed).toBe(true);
    const next = await training.getNextWorkout();
    expect(next.template?.id).toBe(b.id);
    expect(next.template?.exercises[0]?.last_sets[0]).toMatchObject({ reps: 9, weight_kg: 25 });
    const second = await training.updateTemplate('claude', { code: 'A', exercises: [prescription] });
    expect(second.version).toBe(2);
    await training.logWorkout('pwa', { idempotency_key: 'test-skip', template_id: b.id, date: '2026-11-19', status: 'skipped' });
    expect((await training.getNextWorkout()).next).toBe('B');
  });
});
