import { serve } from '@hono/node-server';
import { z } from 'zod';
import { createApp } from './app.js';
import { connect, requireDatabaseUrl } from './db/connect.js';

const port = z.coerce.number().int().min(1).max(65_535).parse(process.env.PORT ?? 3000);
const hostname = process.env.HOST ?? '127.0.0.1';
const connection = connect(requireDatabaseUrl());
const app = createApp(connection.db);
const server = serve({ fetch: app.fetch, hostname, port }, () => {
  console.log(`Fuel listening on ${hostname}:${port}.`);
});

function shutdown() {
  server.close(() => {
    void connection.close();
  });
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
