import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { connect } from '../db/connect.js';
import type { Database } from '../db/connect.js';

export function spikeDatabaseUrl() {
  const value = process.env.FUEL_SPIKE_DATABASE_URL;
  if (!value) return undefined;
  const url = z.url({ protocol: /^postgres(?:ql)?$/ }).parse(value);
  if (new URL(url).pathname !== '/fuel_spike') throw new Error('The test connector requires the fuel_spike database.');
  return url;
}

export async function assertSpikeDatabase(db: Database) {
  const result = await db.execute(sql`select current_database() as name`);
  if (result.rows[0]?.name !== 'fuel_spike') throw new Error('The test connector must only connect to fuel_spike.');
}

export async function connectSpike() {
  const url = spikeDatabaseUrl();
  if (!url) return undefined;
  const hash = z.string().regex(/^[a-f0-9]{64}$/);
  const claudeHash = hash.parse(process.env.FUEL_SPIKE_CLAUDE_HASH);
  const chatgptHash = hash.parse(process.env.FUEL_SPIKE_CHATGPT_HASH);
  if (claudeHash === chatgptHash) throw new Error('Use separate credentials for the two test clients.');
  const approvalUrl = z.url({ protocol: /^https$/ }).optional().parse(process.env.FUEL_SPIKE_APPROVAL_URL);
  const connection = connect(url);
  try {
    await assertSpikeDatabase(connection.db);
    return { ...connection, claudeHash, chatgptHash, approvalUrl };
  } catch (error) {
    await connection.close();
    throw error;
  }
}
