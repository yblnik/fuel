import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, eq, gt, isNull, lte, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import type { Database } from '../db/connect.js';
import { testOAuthClients as clients, testOAuthRequests as requests, testOAuthTokens as tokens } from './oauth-schema.js';

const callback = 'https://claude.ai/api/mcp/auth_callback';

const uuid = z.uuid();
const secret = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const codeVerifier = z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/);
const registration = z.object({
  redirect_uris: z.array(z.literal(callback)).length(1),
  response_types: z.array(z.literal('code')).length(1).optional(),
  grant_types: z.array(z.enum(['authorization_code', 'refresh_token'])).min(1).max(2).optional(),
  token_endpoint_auth_method: z.enum(['none', 'client_secret_post', 'client_secret_basic']).default('client_secret_basic'),
});
const authorizationFields = {
  client_id: uuid, redirect_uri: z.literal(callback), response_type: z.literal('code'),
  code_challenge: secret, code_challenge_method: z.literal('S256'),
  state: z.string().min(1).max(1024).optional(),
};

export function hashCredential(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

export function credentialMatches(value: string, expectedHash: string) {
  return timingSafeEqual(Buffer.from(hashCredential(value), 'hex'), Buffer.from(expectedHash, 'hex'));
}

function newSecret() { return randomBytes(32).toString('base64url'); }
function after(seconds: number) { return new Date(Date.now() + seconds * 1_000); }

function issueTokens(client_id: string, scope: string) {
  const access_token = newSecret();
  const refresh_token = newSecret();
  const expires_in = 30 * 60;
  return {
    response: { access_token, refresh_token, expires_in, scope, token_type: 'Bearer' },
    row: {
      client_id, access_hash: hashCredential(access_token), refresh_hash: hashCredential(refresh_token),
      access_expires_at: after(expires_in), refresh_expires_at: after(30 * 24 * 60 * 60),
    },
  };
}

function clientCredentials(header: string | undefined, form: URLSearchParams) {
  if (!header) return { id: form.get('client_id'), secret: form.get('client_secret'), method: form.has('client_secret') ? 'client_secret_post' : 'none' };
  if (!header.startsWith('Basic ') || form.has('client_id') || form.has('client_secret')) return;
  const parts = Buffer.from(header.slice(6), 'base64').toString('utf8').split(':');
  if (parts.length !== 2) return;
  return { id: parts[0], secret: parts[1], method: 'client_secret_basic' };
}

type Approval = { kind: 'site'; url: string; keyHash: string } | { kind: 'owner'; keyHash: string };

export function createOAuth(db: Database, base: string, scope: string, approval: Approval) {
  const resource = `${base}/mcp`;
  const issuer = `${base}/oauth`;
  const { origin, pathname } = new URL(issuer);
  const cookiePath = `${pathname}/`;
  const resourceMetadata = `${origin}/.well-known/oauth-protected-resource${new URL(resource).pathname}`;
  const approvalUrl = approval.kind === 'site' ? approval.url : `${issuer}/consent`;
  const serverMetadata = {
    issuer,
    authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`,
    registration_endpoint: `${issuer}/register`, revocation_endpoint: `${issuer}/revoke`,
    response_types_supported: ['code'], response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    revocation_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    scopes_supported: [scope],
  };
  const authorization = z.object({ ...authorizationFields, scope: z.literal(scope).optional(), resource: z.literal(resource).optional() });
  const grantData = z.discriminatedUnion('grant_type', [
    z.object({ grant_type: z.literal('authorization_code'), code: secret, code_verifier: codeVerifier, redirect_uri: z.literal(callback), resource: z.literal(resource).optional() }),
    z.object({ grant_type: z.literal('refresh_token'), refresh_token: secret, scope: z.literal(scope).optional(), resource: z.literal(resource).optional() }),
  ]);
  const routes = new Hono();
  let window = { reset: 0, count: 0 };
  routes.use('*', async (context, next) => {
    context.header('Cache-Control', 'no-store');
    context.header('Referrer-Policy', 'no-referrer');
    if (window.reset <= Date.now()) window = { reset: Date.now() + 60_000, count: 0 };
    if (++window.count > 120) return context.json({ error: 'temporarily_unavailable' }, 429);
    await next();
  });
  routes.use('*', bodyLimit({ maxSize: 8192 }));

  async function findClient(id: string) {
    const [client] = await db.select().from(clients).where(and(eq(clients.id, id), gt(clients.expires_at, new Date())));
    return client;
  }

  async function authenticatedClient(header: string | undefined, form: URLSearchParams) {
    const received = clientCredentials(header, form);
    if (!received || !uuid.safeParse(received.id).success) return;
    const client = await findClient(received.id!);
    if (!client || received.method !== client.auth_method) return;
    if (client.secret_hash && (!received.secret || !credentialMatches(received.secret, client.secret_hash))) return;
    return client;
  }

  routes.get('/resource-metadata', (c) => c.json({ resource, authorization_servers: [issuer], scopes_supported: [scope], bearer_methods_supported: ['header'] }));
  routes.get('/server-metadata', (c) => c.json(serverMetadata));

  routes.post('/register', async (c) => {
    const input = registration.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: 'invalid_client_metadata', error_description: 'Use the Claude OAuth callback.' }, 400);
    const metadata = input.data;
    const clientSecret = metadata.token_endpoint_auth_method === 'none' ? undefined : newSecret();
    const client = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(4, 1)`);
      await tx.delete(clients).where(lte(clients.expires_at, new Date()));
      const [{ count } = { count: 0 }] = await tx.select({ count: sql<number>`count(*)::int` }).from(clients);
      if (count >= 500) return;
      const [row] = await tx.insert(clients).values({
        auth_method: metadata.token_endpoint_auth_method, secret_hash: clientSecret ? hashCredential(clientSecret) : null,
        expires_at: after(90 * 24 * 60 * 60),
      }).returning();
      return row;
    });
    if (!client) return c.json({ error: 'temporarily_unavailable' }, 503);
    return c.json({
      client_id: client.id, ...metadata,
      grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], scope,
      ...(clientSecret ? { client_secret: clientSecret, client_secret_expires_at: Math.floor(client.expires_at.getTime() / 1000) } : {}),
    }, 201);
  });

  routes.get('/authorize', async (c) => {
    const query = new URL(c.req.url).searchParams;
    const input = authorization.safeParse(Object.fromEntries(query));
    if (!input.success || new Set(query.keys()).size !== query.size || !await findClient(input.data.client_id)) {
      return c.text('Invalid Claude authorization request. Start again from Claude Connectors.', 400);
    }
    const browser = newSecret();
    await db.delete(requests).where(lte(requests.expires_at, new Date()));
    const [request] = await db.insert(requests).values({
      client_id: input.data.client_id, redirect_uri: input.data.redirect_uri, state: input.data.state,
      challenge: input.data.code_challenge, browser_hash: hashCredential(browser), expires_at: after(600),
    }).returning({ id: requests.id });
    if (!request) return c.text('Unable to start authorization.', 503);
    setCookie(c, `fuel_oauth_${request.id}`, browser, {
      path: cookiePath, httpOnly: true, secure: true, sameSite: 'Lax', maxAge: 600,
    });
    const url = new URL(approvalUrl);
    url.searchParams.set('request', request.id);
    return c.redirect(url.href, 303);
  });

  if (approval.kind === 'site') {
    routes.post('/approve', async (c) => {
      const header = c.req.header('Authorization');
      if (!header?.startsWith('Bearer ') || !credentialMatches(header.slice(7), approval.keyHash)) return c.json({ error: 'unauthorized' }, 401);
      const input = z.strictObject({ request: uuid }).safeParse(await c.req.json().catch(() => null));
      if (!input.success) return c.json({ error: 'invalid_request' }, 400);
      const [request] = await db.update(requests).set({ approved: true }).where(and(
        eq(requests.id, input.data.request), isNull(requests.code_hash), gt(requests.expires_at, new Date()),
      )).returning({ id: requests.id });
      if (!request) return c.json({ error: 'Start again from Claude Connectors.' }, 410);
      return c.json({ complete_url: `${issuer}/complete?request=${request.id}` });
    });
  } else {
    routes.get('/consent', (c) => {
      const id = uuid.safeParse(c.req.query('request'));
      if (!id.success || !getCookie(c, `fuel_oauth_${id.data}`)) return c.text('Start again from Claude Connectors.', 400);
      c.header('Referrer-Policy', 'strict-origin');
      c.header('Content-Security-Policy', "default-src 'none'; form-action 'self' https://claude.ai; frame-ancestors 'none'; base-uri 'none'");
      return c.html(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Allow Claude</title><main><h1>Allow Claude</h1><p>Claude will be able to read and write your Fuel diary and read any glucose data you add. Data returned by Fuel tools is sent to Claude.</p><form method="post" action="${pathname}/consent"><input type="hidden" name="request" value="${id.data}"><label>Fuel access key <input type="password" name="key" required autocomplete="current-password"></label> <button>Allow Claude</button></form></main></html>`);
    });
    routes.post('/consent', async (c) => {
      if (c.req.header('Origin') !== origin) return c.text('Start again from Claude Connectors.', 403);
      const input = z.strictObject({ request: uuid, key: z.string().regex(/^[a-f0-9]{64}$/) })
        .safeParse(await c.req.parseBody().catch(() => null));
      if (!input.success || !credentialMatches(input.data.key, approval.keyHash)) return c.text('Invalid Fuel access key.', 401);
      const browser = secret.safeParse(getCookie(c, `fuel_oauth_${input.data.request}`));
      if (!browser.success) return c.text('Open this approval in the browser where you started connecting Claude.', 400);
      const [request] = await db.update(requests).set({ approved: true }).where(and(
        eq(requests.id, input.data.request), eq(requests.browser_hash, hashCredential(browser.data)),
        isNull(requests.code_hash), gt(requests.expires_at, new Date()),
      )).returning({ id: requests.id });
      if (!request) return c.text('This approval has expired. Start again from Claude Connectors.', 410);
      return c.redirect(`${issuer}/complete?request=${request.id}`, 303);
    });
  }

  routes.get('/complete', async (c) => {
    const id = uuid.safeParse(c.req.query('request'));
    const browser = id.success ? secret.safeParse(getCookie(c, `fuel_oauth_${id.data}`)) : undefined;
    if (!id.success || !browser?.success) return c.text('Open this approval in the same browser where you started connecting Claude.', 400);
    const code = newSecret();
    const [row] = await db.update(requests).set({ code_hash: hashCredential(code), expires_at: after(90) }).where(and(
      eq(requests.id, id.data), eq(requests.browser_hash, hashCredential(browser.data)), eq(requests.approved, true),
      isNull(requests.code_hash), gt(requests.expires_at, new Date()),
    )).returning();
    if (!row) return c.text('This approval has expired. Start again from Claude Connectors.', 410);
    setCookie(c, `fuel_oauth_${row.id}`, '', { path: cookiePath, httpOnly: true, secure: true, sameSite: 'Lax', maxAge: 0 });
    const url = new URL(row.redirect_uri);
    url.searchParams.set('code', code);
    if (row.state) url.searchParams.set('state', row.state);
    return c.redirect(url.href, 303);
  });

  routes.post('/token', async (c) => {
    if (!c.req.header('Content-Type')?.startsWith('application/x-www-form-urlencoded')) return c.json({ error: 'invalid_request' }, 400);
    const form = new URLSearchParams(await c.req.text());
    const grant = grantData.safeParse(Object.fromEntries(form));
    if (!grant.success || new Set(form.keys()).size !== form.size) return c.json({ error: 'invalid_request' }, 400);
    const client = await authenticatedClient(c.req.header('Authorization'), form);
    if (!client) return c.json({ error: 'invalid_client' }, 401);
    const next = issueTokens(client.id, scope);
    const data = grant.data;
    const now = new Date();
    if (data.grant_type === 'authorization_code') {
      const challenge = createHash('sha256').update(data.code_verifier).digest('base64url');
      const exchanged = await db.transaction(async (tx) => {
        const [request] = await tx.delete(requests).where(and(
          eq(requests.code_hash, hashCredential(data.code)), eq(requests.challenge, challenge),
          eq(requests.client_id, client.id), eq(requests.redirect_uri, data.redirect_uri), gt(requests.expires_at, now),
        )).returning({ id: requests.id });
        if (!request) return false;
        await tx.delete(tokens).where(lte(tokens.refresh_expires_at, now));
        await tx.insert(tokens).values(next.row);
        return true;
      });
      if (!exchanged) return c.json({ error: 'invalid_grant' }, 400);
    } else {
      const [updated] = await db.update(tokens).set(next.row).where(and(
        eq(tokens.refresh_hash, hashCredential(data.refresh_token)), eq(tokens.client_id, client.id), gt(tokens.refresh_expires_at, now),
      )).returning({ id: tokens.id });
      if (!updated) return c.json({ error: 'invalid_grant' }, 400);
    }
    return c.json(next.response);
  });

  routes.post('/revoke', async (c) => {
    if (!c.req.header('Content-Type')?.startsWith('application/x-www-form-urlencoded')) return c.json({ error: 'invalid_request' }, 400);
    const form = new URLSearchParams(await c.req.text());
    const token = secret.safeParse(form.get('token'));
    if (!token.success || new Set(form.keys()).size !== form.size) return c.json({ error: 'invalid_request' }, 400);
    const client = await authenticatedClient(c.req.header('Authorization'), form);
    if (!client) return c.json({ error: 'invalid_client' }, 401);
    const hash = hashCredential(token.data);
    await db.delete(tokens).where(and(eq(tokens.client_id, client.id), sql`(${tokens.access_hash} = ${hash} or ${tokens.refresh_hash} = ${hash})`));
    return c.body(null, 200);
  });

  return {
    routes,
    challenge: `Bearer resource_metadata="${resourceMetadata}", scope="${scope}"`,
    async accepts(header: string | undefined) {
      const token = header?.startsWith('Bearer ') && secret.safeParse(header.slice(7));
      if (!token || !token.success) return false;
      const now = new Date();
      const [row] = await db.select({ id: tokens.id }).from(tokens).innerJoin(clients, eq(tokens.client_id, clients.id)).where(and(
        eq(tokens.access_hash, hashCredential(token.data)), gt(tokens.access_expires_at, now), gt(clients.expires_at, now),
      ));
      return Boolean(row);
    },
  };
}

export function createTestOAuth(db: Database, approvalUrl: string, ownerHash: string) {
  return createOAuth(db, 'https://resalecommunity.store/fuel-test', 'fuel:test', { kind: 'site', url: approvalUrl, keyHash: ownerHash });
}
