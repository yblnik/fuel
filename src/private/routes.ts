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

const base = 'https://resalecommunity.store/fuel-private';
const path = '/fuel-private';
const origin = new URL(base).origin;
const cookieName = '__Secure-fuel_owner';
const dexcomCookie = '__Secure-fuel_dexcom';
const cookie = { path: `${path}/`, secure: true, httpOnly: true, sameSite: 'Strict' as const };
const sessionAge = 12 * 60 * 60;
const ownerKey = z.string().regex(/^[a-f0-9]{64}$/);
const sessionKey = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const actionNames = new Set(['get_day', 'get_range', 'log_food', 'correct_entry', 'set_entry_status', 'search_foods', 'get_recipe']);

export function privateKeyHash() {
  const stored = process.env.FUEL_OWNER_KEY_HASH;
  return stored ? ownerKey.parse(stored) : undefined;
}

const login = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${path}/login.css"><title>Fuel</title><main><h1>Fuel</h1><form method="post" action="${path}/login"><label>Fuel access key <input type="password" name="key" required autocomplete="current-password" autocapitalize="none" spellcheck="false"></label> <button>Sign in</button></form></main></html>`;
const home = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Fuel</title><main><h1>Fuel</h1><p>Your private diary is ready.</p><form method="post" action="${path}/logout"><button>Sign out</button></form></main></html>`;
const webRoot = new URL('../private-web/', import.meta.url);
const contentSecurity = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; form-action 'self' https://sandbox-api.dexcom.com https://api.dexcom.com https://api.dexcom.eu https://api.dexcom.jp; frame-ancestors 'none'; base-uri 'none'";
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
      eq(ownerSessions.key_hash, hashCredential(key.data)), gt(ownerSessions.expires_at, new Date()),
    ));
    return Boolean(row);
  }

  app.get('/', async (c) => {
    if (!await sessionMatches(getCookie(c, cookieName))) return c.html(login);
    return c.html(await readFile(new URL('index.html', webRoot), 'utf8').catch(() => home));
  });
  app.post('/login', bodyLimit({ maxSize: 2_048 }), async (c) => {
    if (c.req.header('Origin') !== origin) return c.text('Open the private Fuel page and sign in again.', 403);
    const input = z.strictObject({ key: ownerKey }).safeParse(await c.req.parseBody().catch(() => null));
    if (!input.success || !credentialMatches(input.data.key, keyHash)) return c.text('Invalid Fuel access key.', 401);
    const token = randomBytes(32).toString('base64url');
    const previous = sessionKey.safeParse(getCookie(c, cookieName));
    await db.transaction(async (tx) => {
      await tx.delete(ownerSessions).where(lte(ownerSessions.expires_at, new Date()));
      if (previous.success) await tx.delete(ownerSessions).where(eq(ownerSessions.key_hash, hashCredential(previous.data)));
      await tx.insert(ownerSessions).values({ key_hash: hashCredential(token), expires_at: new Date(Date.now() + sessionAge * 1000) });
    });
    setCookie(c, cookieName, token, { ...cookie, maxAge: sessionAge });
    return c.redirect(`${path}/`, 303);
  });
  app.post('/logout', async (c) => {
    if (c.req.header('Origin') !== origin) return c.text('Open Fuel to sign out.', 403);
    const key = sessionKey.safeParse(getCookie(c, cookieName));
    if (key.success) await db.delete(ownerSessions).where(eq(ownerSessions.key_hash, hashCredential(key.data)));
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
