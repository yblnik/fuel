import { connect, requireDatabaseUrl } from '../db/connect.js';
import { createDexcom, dexcomSettings } from './dexcom.js';

async function main() {
  const config = dexcomSettings();
  if (!config) return;
  const argument = process.argv[2];
  const days = argument == null ? undefined : Number(argument);
  if (days != null && (!Number.isInteger(days) || days < 1 || days > 365)) throw new Error('Invalid Dexcom backfill size.');
  const connection = connect(requireDatabaseUrl());
  try {
    const result = await createDexcom(connection.db, config).sync(days);
    console.log(result.connected ? `Fuel Dexcom sync added ${result.inserted} readings.` : 'Fuel Dexcom sync is awaiting authorization.');
  } finally {
    await connection.close();
  }
}

main().catch(() => {
  console.error('Fuel Dexcom sync failed.');
  process.exitCode = 1;
});
