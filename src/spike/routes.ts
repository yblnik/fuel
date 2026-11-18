import { createHash, timingSafeEqual } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { ZodError } from 'zod';
import type { ZodType } from 'zod';
import type { Database } from '../db/connect.js';
import { DomainError } from '../domain/errors.js';
import { createFuel } from '../domain/fuel.js';
import { spikeToolCatalog, spikeTools } from './contracts.js';
import type { SpikeTool } from './contracts.js';
import { createTestOAuth } from './oauth.js';

const instructions = 'Call get_context first. This diary accepts fictional food and portions only. Use test names starting with “Test ”. Never invent or enter real personal or health information here.';

export type SpikeConfig = { db: Database; claudeHash: string; chatgptHash: string; approvalUrl?: string };

function authorize(header: string | undefined, expected: Buffer) {
  if (!header?.startsWith('Bearer ')) return false;
  const digest = createHash('sha256').update(header.slice(7)).digest();
  return timingSafeEqual(digest, expected);
}

function toolError(error: unknown) {
  if (error instanceof DomainError) return error.message;
  if (error instanceof ZodError) return 'The input did not match the test diary tool schema.';
  return 'The Fuel test diary is temporarily unavailable.';
}

export function createSpikeRoutes({ db, claudeHash, chatgptHash, approvalUrl }: SpikeConfig) {
  const fuel = createFuel(db);
  const app = new Hono();
  const hashes = { claude: Buffer.from(claudeHash, 'hex'), 'chatgpt-gpt': Buffer.from(chatgptHash, 'hex') };
  const windows = new Map<keyof typeof hashes, { until: number; count: number }>();
  const oauth = approvalUrl ? createTestOAuth(db, approvalUrl, chatgptHash) : undefined;
  if (oauth) app.route('/oauth', oauth.routes);

  app.use('*', async (context, next) => {
    context.header('Cache-Control', 'no-store');
    const client = context.req.path.endsWith('/mcp') ? 'claude' : 'chatgpt-gpt';
    const header = context.req.header('Authorization');
    if (!authorize(header, hashes[client]) && !(client === 'claude' && await oauth?.accepts(header))) {
      if (client === 'claude' && oauth) context.header('WWW-Authenticate', oauth.challenge);
      return context.json({ error: 'Unauthorized' }, 401);
    }
    const now = Date.now();
    let window = windows.get(client);
    if (!window || window.until <= now) {
      window = { until: now + 60_000, count: 0 };
      windows.set(client, window);
    }
    if (++window.count > 60) {
      context.header('Retry-After', String(Math.ceil((window.until - now) / 1_000)));
      return context.json({ error: 'Rate limit reached' }, 429);
    }
    await next();
  });
  app.use('*', bodyLimit({ maxSize: 65_536 }));

  async function callTool(name: SpikeTool, payload: unknown, client: keyof typeof hashes) {
    switch (name) {
      case 'get_context': {
        spikeTools.get_context.inputSchema.parse(payload);
        const today = await fuel.getDay({});
        const pending = today.slots.flatMap(({ entries }) => entries.filter(({ status }) => status === 'pending'));
        return { today, pending, instructions };
      }
      case 'get_day':
        return fuel.getDay(payload);
      case 'log_food': {
        const input = spikeTools.log_food.inputSchema.parse(payload);
        if (input.entries.some((item) => !item.free_text?.startsWith('Test ') || Boolean(item.note))) {
          throw new DomainError('invalid_input', 'Use fictional free-text foods named “Test …” and omit notes.');
        }
        return fuel.logFood(client, input);
      }
    }
  }

  app.all('/mcp', async (context) => {
    const server = new McpServer({ name: 'Fuel Test Diary', version: '0.2.0' }, { instructions });
    for (const name of Object.keys(spikeTools) as SpikeTool[]) {
      server.registerTool<ZodType, ZodType>(name, spikeTools[name], async (payload) => {
        try {
          const structuredContent = await callTool(name, payload, 'claude');
          const summary = name === 'log_food' ? 'Test diary write processed.' : 'Test diary ready. See carb ranges per item and slot.';
          return { structuredContent, content: [{ type: 'text', text: summary }] };
        } catch (error) {
          return { isError: true, content: [{ type: 'text', text: toolError(error) }] };
        }
      });
    }
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
    await server.connect(transport);
    try {
      return await transport.handleRequest(context.req.raw);
    } finally {
      await server.close();
    }
  });

  app.get('/api/tools', (context) => context.json({ tools: spikeToolCatalog() }));

  app.post('/api/:tool', async (context) => {
    const name = context.req.param('tool');
    if (!Object.hasOwn(spikeTools, name)) return context.json({ error: 'Tool not found' }, 404);
    try {
      return context.json(await callTool(name as SpikeTool, await context.req.json(), 'chatgpt-gpt'));
    } catch (error) {
      if (error instanceof SyntaxError) return context.json({ error: 'Send a valid JSON object.' }, 400);
      const status = error instanceof DomainError && error.code === 'conflict' ? 409
        : error instanceof DomainError || error instanceof ZodError ? 400 : 503;
      return context.json({ error: toolError(error) }, status);
    }
  });

  return app;
}
