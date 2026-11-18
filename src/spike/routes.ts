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
import { callFoodTool, diaryInstructions, testInstructions } from './food-tools.js';
import { callTrainingTool, privateCatalog, privateTools } from '../private/training-tools.js';
import type { PrivateTool, TrainingTool } from '../private/training-tools.js';
import type { Client } from '../domain/model.js';
import { callGlucoseTool, glucoseTools } from '../glucose/tools.js';
import type { GlucoseTool } from '../glucose/tools.js';

export type SpikeConfig = { db: Database; claudeHash: string; chatgptHash: string; approvalUrl?: string };

function authorize(header: string | undefined, expected: Buffer) {
  if (!header?.startsWith('Bearer ')) return false;
  const digest = createHash('sha256').update(header.slice(7)).digest();
  return timingSafeEqual(digest, expected);
}

function toolError(error: unknown) {
  if (error instanceof DomainError) return error.message;
  if (error instanceof ZodError) return 'The input did not match the Fuel tool schema.';
  return 'Fuel is temporarily unavailable.';
}

function reportToolError(name: PrivateTool, error: unknown) {
  if (!(error instanceof DomainError || error instanceof ZodError || error instanceof SyntaxError)) {
    console.error(`Fuel tool ${name} could not complete its request.`);
  }
}

export function createSpikeRoutes({ db, claudeHash, chatgptHash, approvalUrl }: SpikeConfig) {
  const app = new Hono();
  const hashes = { claude: Buffer.from(claudeHash, 'hex'), 'chatgpt-gpt': Buffer.from(chatgptHash, 'hex') };
  const windows = new Map<keyof typeof hashes, { until: number; count: number }>();
  const oauth = approvalUrl ? createTestOAuth(db, approvalUrl, chatgptHash) : undefined;
  if (oauth) app.route('/oauth', oauth.routes);

  app.use('*', async (context, next) => {
    context.header('Cache-Control', 'no-store');
    const client = context.req.path.endsWith('/mcp') ? 'claude' : 'chatgpt-gpt';
    const header = context.req.header('Authorization');
    const accepted = client === 'claude' && oauth ? await oauth.accepts(header) : authorize(header, hashes[client]);
    if (!accepted) {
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
  attachFoodRoutes(app, db, true);
  return app;
}

export function attachFoodRoutes(app: Hono, db: Database, sandbox: boolean, acceptsAction?: (header: string | undefined) => boolean) {
  const fuel = createFuel(db);
  const activeTools = sandbox ? spikeTools : privateTools;
  const schemas = (name: PrivateTool) => sandbox ? spikeTools[name as SpikeTool] : privateTools[name];

  async function call(name: PrivateTool, client: Client, args: unknown) {
    if (!sandbox && name === 'get_context') {
      spikeTools.get_context.inputSchema.parse(args);
      const [context, next_workout] = await Promise.all([fuel.getContext(), callTrainingTool(db, client, 'get_next_workout', {})]);
      return privateTools.get_context.outputSchema.parse(JSON.parse(JSON.stringify({ ...context, next_workout, instructions: diaryInstructions })));
    }
    if (Object.hasOwn(spikeTools, name)) return callFoodTool(fuel, client, name as SpikeTool, args, sandbox);
    const result = await (Object.hasOwn(glucoseTools, name) ? callGlucoseTool(db, name as GlucoseTool, args)
      : callTrainingTool(db, client, name as TrainingTool, args));
    return schemas(name).outputSchema.parse(JSON.parse(JSON.stringify(result)));
  }
  app.use('*', bodyLimit({ maxSize: 65_536 }));
  app.all('/mcp', async (context) => {
    const server = new McpServer({ name: sandbox ? 'Fuel Test Diary' : 'Fuel', version: '0.4.0' }, { instructions: sandbox ? testInstructions : diaryInstructions });
    for (const name of Object.keys(activeTools) as PrivateTool[]) {
      server.registerTool<ZodType, ZodType>(name, schemas(name), async (payload) => {
        try {
          const structuredContent = await call(name, 'claude', payload);
          const summary = name === 'get_day' || name === 'get_range' || name === 'get_context'
            ? 'See the diary and carb ranges per item and meal slot.' : 'Fuel operation completed.';
          return { structuredContent, content: [{ type: 'text', text: summary }] };
        } catch (error) {
          reportToolError(name, error);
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

  app.get('/api/tools', (context) => context.json({ tools: sandbox ? spikeToolCatalog() : privateCatalog() }));

  app.post('/api/:tool', async (context) => {
    const name = context.req.param('tool');
    if (!Object.hasOwn(activeTools, name)) return context.json({ error: 'Tool not found' }, 404);
    try {
      const header = context.req.header('Authorization');
      const client = sandbox || acceptsAction?.(header) ? 'chatgpt-gpt' : header ? 'claude' : 'pwa';
      return context.json(await call(name as PrivateTool, client, await context.req.json()));
    } catch (error) {
      reportToolError(name as PrivateTool, error);
      if (error instanceof SyntaxError) return context.json({ error: 'Send a valid JSON object.' }, 400);
      const status = error instanceof DomainError && error.code === 'conflict' ? 409
        : error instanceof DomainError && error.code === 'not_found' ? 404
          : error instanceof DomainError || error instanceof ZodError ? 400 : 503;
      return context.json({ error: toolError(error) }, status);
    }
  });

}
