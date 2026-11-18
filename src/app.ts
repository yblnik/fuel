import { Hono } from 'hono';
import { sql } from 'drizzle-orm';
import type { Database } from './db/connect.js';
import { createSpikeRoutes } from './spike/routes.js';
import type { SpikeConfig } from './spike/routes.js';

export function createApp(db: Database, spike?: SpikeConfig) {
  const app = new Hono();
  app.get('/health', async (context) => {
    context.header('Cache-Control', 'no-store');
    try {
      await db.execute(sql`select 1 from food_entries limit 0`);
      return context.json({ status: 'ok' });
    } catch {
      return context.json({ status: 'unavailable' }, 503);
    }
  });
  if (spike) app.route('/test', createSpikeRoutes(spike));
  return app;
}
