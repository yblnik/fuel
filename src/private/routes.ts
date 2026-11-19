import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { and, eq, gt, lte } from 'drizzle-orm';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import type { Database } from '../db/connect.js';
import { ownerSessions } from '../db/schema.js';
import { createOAuth, credentialMatches, hashCredential } from '../spike/oauth.js';
import { attachFoodRoutes } from '../spike/routes.js';
import { privateCatalog } from './training-tools.js';
import { exportFuel } from './export.js';
import { createDexcom, dexcomSettings, importPersonalGlucose, removePersonalGlucose } from '../glucose/dexcom.js';
import { parseClarity } from '../glucose/clarity.js';
import { DomainError } from '../domain/errors.js';
import { createUnlock, ownerKey } from './unlock.js';
import { unlockPage } from './unlock-page.js';
import { correctEstimatedItem, estimateMeal, parseChatEstimate } from './meal-estimate.js';
import { defaultMealAi, localMealAi, mealAiOptions, observeSubscription, SubscriptionError } from './meal-ai.js';

const base = 'https://resalecommunity.store/fuel-private';
const path = '/fuel-private';
const origin = new URL(base).origin;
const cookieName = '__Secure-fuel_owner';
const dexcomCookie = '__Secure-fuel_dexcom';
const cookie = { path: `${path}/`, secure: true, httpOnly: true, sameSite: 'Strict' as const };
const sessionKey = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const actionNames = new Set(['get_day', 'get_range', 'log_food', 'correct_entry', 'set_entry_status', 'search_foods', 'get_recipe']);

export function privateKeyHash() {
  const stored = process.env.FUEL_OWNER_KEY_HASH;
  return stored ? ownerKey.parse(stored) : undefined;
}

const home = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Fuel</title><main><h1>Fuel</h1><p>Your private diary is ready.</p><form method="post" action="${path}/logout"><button>Sign out</button></form></main></html>`;
const webRoot = new URL('../private-web/', import.meta.url);
const contentSecurity = [
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'",
  "manifest-src 'self'; worker-src 'self'",
  // The sandbox API redirects via Dexcom's platform host to its developer login.
  "form-action 'self' https://sandbox-api.dexcom.com https://developer-api-prod-us.platform.dexcomdev.com"
    + " https://developer.dexcom.com https://api.dexcom.com https://api.dexcom.eu https://api.dexcom.jp",
  "frame-ancestors 'none'; base-uri 'none'",
].join('; ');
const publicAssets = new Map([
  ['manifest.webmanifest', 'application/manifest+json'], ['sw.js', 'text/javascript; charset=utf-8'],
  ['login.css', 'text/css; charset=utf-8'],
  ['icons/fuel-192.png', 'image/png'], ['icons/fuel-512.png', 'image/png'],
]);

function openApi(actions = false) {
  const endpoints = privateCatalog().filter(({ name }) => !actions || actionNames.has(name));
  const schemas = Object.fromEntries(endpoints.flatMap(({ name, inputSchema, outputSchema }) =>
    [[`${name}_input`, inputSchema], [`${name}_output`, outputSchema]].map(([id, schema]) => [id,
      JSON.parse(JSON.stringify(schema, (key, value: unknown) => key === '$ref' && typeof value === 'string' && value.startsWith('#')
        ? `#/components/schemas/${id}${value.slice(1)}` : value)),
    ])));
  return {
    openapi: '3.1.0', info: { title: 'Fuel private API', version: '0.4.0' },
    servers: [{ url: base }], security: actions ? [{ oauth: [] }] : [{ oauth: [] }, { ownerSession: [] }],
    components: { schemas, securitySchemes: { oauth: { type: 'http', scheme: 'bearer' }, ownerSession: { type: 'apiKey', in: 'cookie', name: cookieName } } },
    paths: Object.fromEntries(endpoints.map(({ name, description }) => [`/api/${name}`, {
      post: { operationId: name, description, requestBody: { required: true, content: { 'application/json': { schema: { $ref: `#/components/schemas/${name}_input` } } } },
        responses: { '200': { description: 'Success', content: { 'application/json': { schema: { $ref: `#/components/schemas/${name}_output` } } } },
          '400': { description: 'Invalid input' }, '401': { description: 'Authentication required' } } },
    }])),
  };
}

export function createPrivateRoutes(db: Database, keyHash: string) {
  const app = new Hono();
  const unlock = createUnlock(db, keyHash);
  const oauth = createOAuth(db, base, 'fuel:personal', { kind: 'owner', keyHash });
  app.route('/oauth', oauth.routes);
  const config = dexcomSettings();
  const dexcom = config ? createDexcom(db, config) : null;
  const actionKey = process.env.FUEL_GPT_ACTIONS_KEY_HASH;
  const actionHash = actionKey ? ownerKey.parse(actionKey) : null;
  const acceptsAction = (header: string | undefined) => Boolean(actionHash && header?.startsWith('Bearer ')
    && credentialMatches(header.slice(7), actionHash));

  async function staticAsset(name: string, contentType: string, immutable: boolean) {
    const data = await readFile(new URL(name, webRoot)).catch(() => undefined);
    if (!data) return new Response(null, { status: 404 });
    return new Response(new Uint8Array(data), { headers: {
      'Content-Type': contentType, 'Cache-Control': immutable ? 'public,max-age=31536000,immutable' : 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    } });
  }

  for (const [name, mime] of publicAssets) app.get(`/${name}`, () => staticAsset(name, mime, false));
  app.get('/assets/:file', (c) => {
    const name = c.req.param('file');
    if (!/^[\w-]+\.(css|js)$/.test(name)) return c.notFound();
    return staticAsset(`assets/${name}`, name.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8', true);
  });

  let window = { reset: 0, count: 0 };
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    c.header('Referrer-Policy', 'strict-origin');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Content-Security-Policy', contentSecurity);
    if (window.reset <= Date.now()) window = { reset: Date.now() + 60_000, count: 0 };
    if (++window.count > 180) return c.json({ error: 'Rate limit reached' }, 429);
    await next();
  });

  async function sessionMatches(value: string | undefined) {
    const key = sessionKey.safeParse(value);
    if (!key.success) return false;
    const [row] = await db.select({ expires: ownerSessions.expires_at }).from(ownerSessions).where(and(
      eq(ownerSessions.key_hash, unlock.sessionHash(key.data)), gt(ownerSessions.expires_at, new Date()),
    ));
    return Boolean(row);
  }

  app.get('/', async (c) => {
    if (!await sessionMatches(getCookie(c, cookieName))) return c.html(unlockPage(path, c.req.header('Accept-Language'), unlock.usesPassword));
    return c.html(await readFile(new URL('index.html', webRoot), 'utf8').catch(() => home));
  });
  app.get('/unlock', (c) => c.html(unlockPage(path, c.req.header('Accept-Language'), unlock.usesPassword)));
  app.post('/login', bodyLimit({ maxSize: 2_048 }), async (c) => {
    if (c.req.header('Origin') !== origin) return c.text('Open Fuel to unlock it.', 403);
    const input = z.strictObject({ key: z.string() }).safeParse(await c.req.parseBody().catch(() => null));
    const result = await unlock.verify(input.success ? input.data.key : undefined);
    if (!result.accepted) {
      const status = result.retryAfter ? 429 : 401;
      if (result.retryAfter) c.header('Retry-After', String(result.retryAfter));
      return c.html(unlockPage(path, c.req.header('Accept-Language'), unlock.usesPassword, status), status);
    }
    const token = randomBytes(32).toString('base64url');
    const previous = sessionKey.safeParse(getCookie(c, cookieName));
    await db.transaction(async (tx) => {
      await tx.delete(ownerSessions).where(lte(ownerSessions.expires_at, new Date()));
      if (previous.success) await tx.delete(ownerSessions).where(eq(ownerSessions.key_hash, unlock.sessionHash(previous.data)));
      await tx.insert(ownerSessions).values({ key_hash: unlock.sessionHash(token), expires_at: new Date(Date.now() + unlock.maxAge * 1000) });
    });
    setCookie(c, cookieName, token, { ...cookie, maxAge: unlock.maxAge });
    return c.redirect(`${path}/`, 303);
  });
  app.post('/logout', async (c) => {
    if (c.req.header('Origin') !== origin) return c.text('Open Fuel to sign out.', 403);
    const key = sessionKey.safeParse(getCookie(c, cookieName));
    if (key.success) await db.delete(ownerSessions).where(eq(ownerSessions.key_hash, unlock.sessionHash(key.data)));
    setCookie(c, cookieName, '', { ...cookie, maxAge: 0 });
    return c.redirect(`${path}/`, 303);
  });

  app.get('/dexcom/callback', async (c) => {
    c.header('Referrer-Policy', 'no-referrer');
    const state = sessionKey.safeParse(c.req.query('state'));
    const expected = getCookie(c, dexcomCookie);
    setCookie(c, dexcomCookie, '', { ...cookie, path: `${path}/dexcom/callback`, sameSite: 'Lax', maxAge: 0 });
    if (!dexcom || !state.success || !expected || !credentialMatches(state.data, hashCredential(expected))) {
      return c.text('Open Fuel and start a new Dexcom connection.', 400);
    }
    const code = c.req.query('code');
    if (!code || code.length > 4096) return c.redirect(`${path}/?dexcom=cancelled`, 303);
    try {
      await dexcom.complete(code);
      return c.redirect(`${path}/?dexcom=connected`, 303);
    } catch {
      console.error('Fuel could not finish Dexcom authorization.');
      return c.redirect(`${path}/?dexcom=failed`, 303);
    }
  });

  app.use('*', async (c, next) => {
    const isMcp = c.req.path.endsWith('/mcp');
    const header = c.req.header('Authorization');
    if (acceptsAction(header)) {
      const tool = c.req.path.split('/').at(-1);
      if (c.req.method !== 'POST' || !c.req.path.startsWith('/personal/api/') || !tool || !actionNames.has(tool)) {
        return c.json({ error: 'This Actions key cannot access this endpoint.' }, 403);
      }
    } else if (isMcp || header) {
      if (!await oauth.accepts(header)) {
        if (isMcp) c.header('WWW-Authenticate', oauth.challenge);
        return c.json({ error: 'Unauthorized' }, 401);
      }
    } else {
      if (!await sessionMatches(getCookie(c, cookieName))) return c.json({ error: 'Unauthorized' }, 401);
      if (c.req.method === 'POST' && c.req.header('Origin') !== origin) return c.json({ error: 'Forbidden' }, 403);
    }
    await next();
  });

  app.get('/api/openapi.json', (c) => c.json(openApi()));
  app.get('/api/session', (c) => c.json({ unlocked: true }));
  // Android 1.2 still requests this configuration before it can estimate locally.
  app.get('/api/meal-ai', (c) => {
    if (c.req.header('Authorization')) return c.json({ error: 'Open Fuel to estimate a meal.' }, 403);
    return c.json({
      default: defaultMealAi, providers: [localMealAi],
      enabled: false,
    });
  });
  app.get('/api/meal-ai/automation', async (c) => {
    if (c.req.header('Authorization')) return c.json({ error: 'Open Fuel to estimate a meal.' }, 403);
    return c.json(await mealAiOptions());
  });
  const itemCorrection = z.strictObject({
    name: z.string().trim().min(1).max(200),
    grams: z.number().min(.01).max(100_000).nullable(),
    measured: z.boolean(),
  });
  app.post('/api/meal-estimate/item', bodyLimit({ maxSize: 2048 }), async (c) => {
    if (c.req.header('Authorization')) return c.json({ error: 'Open Fuel to edit an estimate.' }, 403);
    const input = itemCorrection.safeParse(await c.req.json<unknown>().catch(() => null));
    if (!input.success) return c.json({ error: 'Enter a food name and an optional weight.' }, 400);
    return c.json(await correctEstimatedItem(db, input.data));
  });
  const chatEstimate = z.object({
    note: z.string().trim().max(800).default(''),
    result: z.string().trim().min(1).max(12_000),
  });
  app.post('/api/meal-estimate/import', bodyLimit({ maxSize: 32_000 }), async (c) => {
    if (c.req.header('Authorization')) return c.json({ error: 'Open Fuel to import an estimate.' }, 403);
    const input = chatEstimate.safeParse(await c.req.json<unknown>().catch(() => null));
    const detected = input.success ? parseChatEstimate(input.data.result) : null;
    if (!input.success || !detected) return c.json({ error: 'Paste the full JSON estimate.' }, 400);
    try {
      return c.json(await estimateMeal(db, { note: input.data.note, detected }));
    } catch (error) {
      if (error instanceof DomainError) return c.json({ error: error.message }, 422);
      throw error;
    }
  });
  let estimationActive = false;
  const selection = z.object({
    provider: z.enum(['local', 'openai']).default('local'),
    model: z.string().regex(/^[a-z0-9.-]{1,40}$/).default(defaultMealAi.model),
    effort: z.enum(['standard', 'detailed', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']).default('standard'),
  });
  app.post('/api/meal-estimate', bodyLimit({ maxSize: 580_000 }), async (c) => {
    if (c.req.header('Authorization')) return c.json({ error: 'Open Fuel to estimate a meal.' }, 403);
    if (estimationActive) return c.json({ error: 'Another meal is being estimated.' }, 429);
    if (!c.req.header('Content-Type')?.toLowerCase().startsWith('multipart/form-data;')) return c.json({ error: 'Send a meal photo or note.' }, 400);
    const body = await c.req.parseBody().catch(() => null);
    const input = z.object({ note: z.string().trim().max(800).default(''), lang: z.enum(['en', 'uk']).default('en') }).safeParse(body);
    if (!input.success || (!input.data.note && !body?.photo)) return c.json({ error: 'Send a meal photo or note.' }, 400);
    const chosen = selection.safeParse(body);
    if (!chosen.success) return c.json({ error: 'Choose an available model and effort.' }, 400);
    const { provider, model, effort } = chosen.data;
    if (provider === 'local' && (model !== defaultMealAi.model || !localMealAi.models[0]!.efforts.includes(effort))) {
      return c.json({ error: 'Choose an available model and effort.' }, 400);
    }
    if (provider === 'openai' && (!body?.model || !body.effort || effort === 'standard' || effort === 'detailed')) {
      return c.json({ error: 'Choose an available model and effort.' }, 400);
    }
    let photo: Buffer | undefined;
    if (body?.photo != null) {
      if (!(body.photo instanceof File) || body.photo.type !== 'image/jpeg' || body.photo.size > 550_000) return c.json({ error: 'Choose a supported meal photo.' }, 400);
      photo = Buffer.from(await body.photo.arrayBuffer());
      if (photo[0] !== 0xff || photo[1] !== 0xd8 || photo[2] !== 0xff) return c.json({ error: 'Choose a supported meal photo.' }, 400);
    }
    if (estimationActive) return c.json({ error: 'Another meal is being estimated.' }, 429);
    estimationActive = true;
    try {
      const observe = provider === 'openai' ? async (note: string) => {
        const result = parseChatEstimate(await observeSubscription({ note, photo, model, effort }));
        if (!result) throw new SubscriptionError('offline');
        return result;
      } : undefined;
      return c.json(await estimateMeal(db, { ...input.data, photo, effort: effort === 'detailed' ? 'detailed' : 'standard', observe }));
    } catch (error) {
      if (error instanceof DomainError) return c.json({ error: error.message }, 422);
      if (error instanceof SubscriptionError) return c.json({ code: error.code }, 409);
      const reason = error instanceof Error ? error.name : 'unknown';
      console.error('Fuel meal estimation could not complete.', { provider, reason });
      return c.json({ error: 'Meal estimation is temporarily unavailable.' }, 503);
    } finally {
      estimationActive = false;
    }
  });
  app.get('/download/android', async (c) => {
    if (c.req.header('Authorization')) return c.json({ error: 'Open Fuel to get the Android app.' }, 403);
    const apk = await readFile('/opt/fuel/mobile/Fuel-Android.apk').catch(() => undefined);
    if (!apk) return c.notFound();
    return c.body(new Uint8Array(apk), 200, {
      'Content-Type': 'application/vnd.android.package-archive', 'Content-Disposition': 'attachment; filename="Fuel-Android.apk"',
    });
  });
  app.get('/api/gpt-actions.json', (c) => {
    if (c.req.header('Authorization')) return c.json({ error: 'Open Fuel to download the GPT Actions schema.' }, 403);
    return c.json(openApi(true));
  });
  app.post('/dexcom/connect', async (c) => {
    if (!dexcom || c.req.header('Authorization')) return c.text('Dexcom connection is unavailable.', 403);
    const state = randomBytes(32).toString('base64url');
    setCookie(c, dexcomCookie, state, { ...cookie, path: `${path}/dexcom/callback`, sameSite: 'Lax', maxAge: 300 });
    return c.redirect(dexcom.authorize(state), 303);
  });
  app.get('/api/dexcom/status', async (c) => {
    if (c.req.header('Authorization')) return c.json({ error: 'Open Fuel to view the Dexcom connection.' }, 403);
    return c.json(dexcom ? await dexcom.status() : { region: null, connected: false, last_sync_at: null });
  });
  app.post('/api/glucose/import', bodyLimit({ maxSize: 5_000_000 }), async (c) => {
    if (c.req.header('Authorization')) return c.json({ error: 'Open Fuel to import glucose readings.' }, 403);
    const zone = z.string().min(1).max(80).safeParse(c.req.query('zone'));
    if (!zone.success) return c.json({ error: 'Supply the CSV time zone.' }, 400);
    try {
      const { values, ignored, unreadable } = parseClarity(await c.req.text(), zone.data);
      return c.json({ ...await importPersonalGlucose(db, values), ignored, unreadable });
    } catch (error) {
      if (error instanceof DomainError) return c.json({ error: error.message }, 400);
      console.error('Fuel could not import a Clarity CSV.');
      return c.json({ error: 'Fuel is temporarily unavailable.' }, 503);
    }
  });
  app.post('/api/glucose/delete', async (c) => {
    if (c.req.header('Authorization')) return c.json({ error: 'Open Fuel to delete glucose readings.' }, 403);
    const input = z.strictObject({ confirm: z.literal(true) }).safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: 'Confirm deletion first.' }, 400);
    await removePersonalGlucose(db);
    return c.json({ deleted: true });
  });
  app.get('/api/export', async (c) => {
    if (c.req.header('Authorization')) return c.json({ error: 'Use the Fuel website to export your diary.' }, 403);
    const format = c.req.query('format') ?? 'json';
    if (format !== 'json' && format !== 'csv') return c.json({ error: 'Choose json or csv.' }, 400);
    const data = await exportFuel(db, format);
    c.header('Content-Disposition', `attachment; filename="fuel-${format === 'csv' ? 'diary' : 'export'}.${format}"`);
    c.header('Content-Type', format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8');
    return c.body(data);
  });
  attachFoodRoutes(app, db, false, acceptsAction);
  return app;
}
