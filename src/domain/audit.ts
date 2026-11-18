import { sql } from 'drizzle-orm';
import type { Transaction } from '../db/connect.js';
import { events } from '../db/schema.js';
import type { Client } from './model.js';

export async function recordEvent(
  db: Transaction,
  client: Client,
  tool: string,
  input: unknown,
  result_ids: string[],
  replay?: Pick<typeof events.$inferInsert, 'idempotency_key' | 'request_hash' | 'duplicate_warnings'>,
) {
  await db.insert(events).values({ created_by_client: client, tool, input, result_ids,
    created_at: sql`clock_timestamp()`, updated_at: sql`clock_timestamp()`, ...replay });
}
