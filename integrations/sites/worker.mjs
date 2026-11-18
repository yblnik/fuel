const protocolVersion = '2026-07-28';
const legacyVersion = '2025-11-25';
const bundledTools = /* FUEL_CATALOG */[];
const tools = new Set(bundledTools.length ? bundledTools.map(({ name }) => name) : ['get_context', 'get_day', 'log_food']);
const instructions = 'Call get_context first. This is a test diary. Use invented food names starting with “Test ” and fictional portions and macros.';
const fuelApi = 'https://resalecommunity.store/fuel-test/api/';
let probedBridge = false;

async function fuel(env, path, args) {
  const token = env?.FUEL_TEST_TOKEN ?? globalThis.process?.env?.FUEL_TEST_TOKEN;
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) {
    console.error('Fuel bridge: invalid token binding', { binding: typeof env?.FUEL_TEST_TOKEN, processBinding: typeof globalThis.process?.env?.FUEL_TEST_TOKEN });
    throw new Error('Fuel bridge is unavailable.');
  }
  const url = new URL(path, env?.FUEL_TEST_API ?? fuelApi);
  const lifetime = new AbortController();
  const timeout = setTimeout(() => lifetime.abort(), 10_000);
  let response;
  try {
    response = await fetch(url, {
      method: args === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(args === undefined ? {} : { body: JSON.stringify(args) }),
      redirect: 'manual',
      signal: lifetime.signal,
    });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw new Error('Fuel returned an unexpected redirect.');
    }
    if (!response.ok) {
      console.warn('Fuel bridge: VPS response', { status: response.status });
      const data = await response.json();
      throw new Error(typeof data.error === 'string' ? data.error : 'Fuel test request failed.');
    }
    return await response.json();
  } catch (error) {
    if (!response) console.error('Fuel bridge: HTTPS failed', { name: error.name });
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function probeBridge(env, context) {
  if (!context?.waitUntil || probedBridge) return;
  probedBridge = true;
  context.waitUntil(fuel(env, 'get_day', {}).then(
    () => console.info('Fuel bridge: authenticated VPS diary read succeeded'),
    () => console.warn('Fuel bridge: authenticated VPS diary read failed'),
  ));
}

function rpc(id, result) {
  return Response.json({ jsonrpc: '2.0', id, result }, { headers: { 'Cache-Control': 'no-store' } });
}

function rpcError(id, code, message) {
  return Response.json({ jsonrpc: '2.0', id, error: { code, message } }, { headers: { 'Cache-Control': 'no-store' } });
}

const pageStyle = 'body{font:1rem/1.6 system-ui,sans-serif;max-width:38rem;margin:10vh auto;padding:0 1.5rem;color:#203327;background:#f5f7f1}h1{font-size:2rem;line-height:1.2}button{font:inherit;background:#254934;color:white;padding:.7rem 1rem;border:0;border-radius:.4rem;cursor:pointer}button:disabled{opacity:.6}ul{padding-inline-start:1.4rem}';

function html(title, content, nonce = '') {
  const csp = `default-src 'none'; style-src 'unsafe-inline'; connect-src 'self'; script-src ${nonce ? `'nonce-${nonce}'` : "'none'"}; form-action 'self' https://resalecommunity.store https://claude.ai; base-uri 'none'; frame-ancestors 'none'`;
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>${pageStyle}</style></head><body><main>${content}</main></body></html>`, {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': csp, 'Cache-Control': 'no-store', 'Referrer-Policy': 'strict-origin' },
  });
}

function diaryPage() {
  const nonce = crypto.randomUUID();
  const definitions = JSON.stringify(bundledTools.filter(({ name }) => name === 'get_day')).replaceAll('<', '\\u003c');
  return html('Fuel test diary', `<h1>Fuel test diary</h1><button type="button" id="load">Read today’s diary</button><p role="status" id="summary"></p><ul id="entries"></ul><script nonce="${nonce}">
const button = document.querySelector('#load');
const summary = document.querySelector('#summary');
const entries = document.querySelector('#entries');
async function loadDay(date) {
  if (date !== undefined && (typeof date !== 'string' || !/^\\d{4}-\\d{2}-\\d{2}$/.test(date))) throw new Error('Enter a valid diary date.');
  button.disabled = true;
  summary.textContent = 'Reading Fuel…';
  try {
    const url = new URL('/diary', location.origin);
    if (date) url.searchParams.set('date', date);
    const response = await fetch(url);
    if (!response.ok) throw new Error('The test diary could not be loaded.');
    const day = await response.json();
    const carbs = day.totals.carbs.midpoint;
    summary.textContent = day.date + ' · ' + (carbs == null ? 'carb total incomplete' : carbs + ' g carbs (midpoint)');
    entries.replaceChildren(...day.slots.flatMap(slot => slot.entries.map(entry => {
      const li = document.createElement('li');
      const range = entry.macros.carbs;
      const carbs = range == null ? 'carbs unknown' : (range.min === range.max ? range.min : range.min + '–' + range.max) + ' g carbs';
      li.textContent = (entry.display_name ?? entry.free_text ?? 'Diary entry') + ' · ' + carbs;
      return li;
    })));
    return day;
  } catch (error) {
    summary.textContent = error.message;
    throw error;
  } finally { button.disabled = false; }
}
button.addEventListener('click', () => { void loadDay().catch(() => {}); });
const registry = document.modelContext ?? navigator.modelContext;
if (typeof registry?.registerTool === 'function') {
  const lifecycle = new AbortController();
  for (const {name,description,inputSchema,annotations} of ${definitions}) {
    try {
      void Promise.resolve(registry.registerTool({name, description, inputSchema, annotations,
        async execute(args) {
          const day = await loadDay(args?.date);
          return { content: [{type:'text', text:JSON.stringify(day)}], structuredContent:day };
        }
      }, {signal:lifecycle.signal})).catch(() => {});
    } catch { /* The diary button remains available. */ }
  }
  addEventListener('pagehide', event => { if (!event.persisted) lifecycle.abort(); });
}
</script>`, nonce);
}

const validId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function approveClaude(request, url, env) {
  const id = url.searchParams.get('request');
  if (!id || !validId.test(id)) return html('Claude connection', '<h1>Claude connection</h1><p>Start the connection in Claude to get a new approval request.</p>');
  if (request.method === 'GET') {
    return html('Allow Claude', `<h1>Allow Claude</h1><p>Claude will be able to read and write fictional entries in your Fuel test diary.</p><form method="post" action="/claude-approval?request=${id}"><button>Allow Claude</button></form>`);
  }
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'GET, POST' } });
  if (request.headers.get('Origin') !== url.origin) return new Response('Open the approval page again.', { status: 403 });
  try {
    const approved = await fuel(env, '../oauth/approve', { request: id });
    const complete = new URL(approved.complete_url);
    if (complete.href !== new URL('../oauth/complete?request=' + id, env?.FUEL_TEST_API ?? fuelApi).href) throw new Error('Unexpected approval redirect.');
    return new Response(null, { status: 303, headers: { Location: complete.href, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
  } catch {
    return html('Claude connection', '<h1>Approval unavailable</h1><p>Start a fresh connection from Claude Connectors.</p>');
  }
}

export default {
  async fetch(request, env, context) {
    const url = new URL(request.url);
    const { pathname } = url;
    if (pathname === '/favicon.ico') return new Response(null, { status: 204 });
    if (pathname === '/' || pathname === '/diary' || pathname === '/claude-approval') {
      if (!request.headers.get('oai-authenticated-user-id')) return new Response('Sign in to Fuel Connector.', { status: 401 });
      if (pathname === '/claude-approval') return approveClaude(request, url, env);
      if (request.method !== 'GET') return new Response(null, { status: 405 });
      if (pathname === '/') return diaryPage();
      const date = url.searchParams.get('date');
      try {
        return Response.json(await fuel(env, 'get_day', date == null ? {} : { date }), { headers: { 'Cache-Control': 'no-store' } });
      } catch {
        return Response.json({ error: 'Fuel diary is unavailable.' }, { status: 503 });
      }
    }
    if (pathname !== '/mcp') return new Response(null, { status: 404 });
    if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });

    let call;
    try {
      call = await request.json();
    } catch {
      return rpcError(null, -32700, 'Parse error');
    }
    if (call?.jsonrpc !== '2.0' || typeof call.method !== 'string') return rpcError(null, -32600, 'Invalid Request');
    const { id, method, params } = call;
    if (id == null) return new Response(null, { status: 202 });

    switch (method) {
      case 'server/discover':
        console.info('Fuel MCP discovery');
        probeBridge(env, context);
        return rpc(id, { supportedVersions: [protocolVersion], capabilities: { tools: {} } });
      case 'initialize':
        return rpc(id, { protocolVersion: legacyVersion, capabilities: { tools: {} }, serverInfo: { name: 'Fuel Connector', version: '0.2.0' }, instructions });
      case 'ping':
        return rpc(id, {});
      case 'tools/list':
        console.info('Fuel MCP tool list');
        probeBridge(env, context);
        if (bundledTools.length) return rpc(id, { tools: bundledTools });
        try {
          return rpc(id, await fuel(env, 'tools'));
        } catch {
          return rpcError(id, -32603, 'Fuel tool catalog is unavailable');
        }
      case 'tools/call':
        if (!tools.has(params?.name)) return rpcError(id, -32602, 'Unknown Fuel tool');
        try {
          const structuredContent = await fuel(env, params.name, params.arguments ?? {});
          return rpc(id, { structuredContent, content: [{ type: 'text', text: JSON.stringify(structuredContent) }] });
        } catch (error) {
          return rpc(id, { isError: true, content: [{ type: 'text', text: error.message || 'Fuel is unavailable.' }] });
        }
      default:
        return rpcError(id, -32601, 'Method not found');
    }
  },
};
