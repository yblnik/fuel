import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { z } from 'zod';
import * as schema from './schema.js';

export function connect(connectionString: string) {
  const pool = new Pool({ connectionString, connectionTimeoutMillis: 5_000 });
  pool.on('error', () => console.error('An idle PostgreSQL connection failed.'));
  return { db: drizzle(pool, { schema }), close: () => pool.end() };
}

const databaseUrl = z.url({ protocol: /^postgres(?:ql)?$/ });

export function requireDatabaseUrl() {
  const result = databaseUrl.safeParse(process.env.DATABASE_URL);
  if (!result.success) throw new Error('Set DATABASE_URL to a PostgreSQL connection string.');
  return result.data;
}

export type Database = ReturnType<typeof connect>['db'];
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
