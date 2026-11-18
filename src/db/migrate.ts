import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { connect, requireDatabaseUrl } from './connect.js';
import { assertSpikeDatabase, spikeDatabaseUrl } from '../spike/config.js';

async function migrateDatabase(url: string, spike = false) {
  const connection = connect(url);
  try {
    if (spike) await assertSpikeDatabase(connection.db);
    await migrate(connection.db, { migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)) });
  } finally {
    await connection.close();
  }
}

try {
  await migrateDatabase(requireDatabaseUrl());
  const spikeUrl = spikeDatabaseUrl();
  if (spikeUrl) await migrateDatabase(spikeUrl, true);
  console.log('Database migrations applied.');
} catch {
  console.error('Database migration failed. Check DATABASE_URL, network access, and migration history.');
  process.exitCode = 1;
}
