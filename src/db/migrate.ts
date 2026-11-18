import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { connect, requireDatabaseUrl } from './connect.js';

try {
  const connection = connect(requireDatabaseUrl());
  try {
    await migrate(connection.db, { migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)) });
    console.log('Database migrations applied.');
  } finally {
    await connection.close();
  }
} catch {
  console.error('Database migration failed. Check DATABASE_URL, network access, and migration history.');
  process.exitCode = 1;
}
