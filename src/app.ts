import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { sql } from 'drizzle-orm';
import type { Database } from './db/connect.js';
import { createSpikeRoutes } from './spike/routes.js';
import type { SpikeConfig } from './spike/routes.js';
import { createPrivateRoutes } from './private/routes.js';

export function createApp(db: Database, spike?: SpikeConfig, ownerKeyHash?: string) {
  const app = new Hono({ strict: false });
  app.onError((error, context) => {
    if (error instanceof HTTPException) return error.getResponse();
    console.error('Fuel request could not be completed.');
    context.header('Cache-Control', 'no-store');
    return context.json({ error: 'Fuel is temporarily unavailable.' }, 503);
  });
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
  if (ownerKeyHash) app.route('/personal', createPrivateRoutes(db, ownerKeyHash));
  return app;
}
