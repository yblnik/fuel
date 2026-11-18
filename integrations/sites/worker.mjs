const protocolVersion = '2026-07-28';
const legacyVersion = '2025-11-25';
const tools = new Set(['get_context', 'get_day', 'log_food']);
const instructions = 'Call get_context first. This is a test diary. Use invented food names starting with “Test ” and fictional portions and macros.';

async function fuel(env, path, args) {
  const url = new URL(path, env.FUEL_TEST_API);
  const response = await fetch(url, {
    method: args === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${env.FUEL_TEST_TOKEN}`, 'Content-Type': 'application/json' },
    ...(args === undefined ? {} : { body: JSON.stringify(args) }),
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(typeof data.error === 'string' ? data.error : 'Fuel test request failed.');
  return data;
}

function rpc(id, result) {
  return Response.json({ jsonrpc: '2.0', id, result }, { headers: { 'Cache-Control': 'no-store' } });
}

function rpcError(id, code, message) {
  return Response.json({ jsonrpc: '2.0', id, error: { code, message } }, { headers: { 'Cache-Control': 'no-store' } });
}

const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Fuel Connector</title><style>body{font:1rem/1.6 system-ui,sans-serif;max-width:38rem;margin:14vh auto;padding:0 1.5rem;color:#203327;background:#f5f7f1}h1{font-size:2rem;line-height:1.2}</style></head><body><main><h1>Fuel Connector</h1><p>This private plugin connects ChatGPT to the test diary on your Fuel VPS.</p><p>Use <strong>Fuel Connector</strong> in a ChatGPT conversation to log a fictional meal or read a test day.</p></main></body></html>`;

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (request.method === 'GET' && pathname === '/') {
      return new Response(page, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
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
        return rpc(id, { supportedVersions: [protocolVersion], capabilities: { tools: {} } });
      case 'initialize':
        return rpc(id, { protocolVersion: legacyVersion, capabilities: { tools: {} }, serverInfo: { name: 'Fuel Connector', version: '0.2.0' }, instructions });
      case 'ping':
        return rpc(id, {});
      case 'tools/list':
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
