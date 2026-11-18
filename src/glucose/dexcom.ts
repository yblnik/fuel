import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { eq, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Database, Transaction } from '../db/connect.js';
import { DomainError } from '../domain/errors.js';
import { dexcomConnections, glucoseReadings, regions } from './schema.js';
import { day, hour, mgPerMmol, readingTime, storeReadings, toMgdl } from './values.js';
import type { Reading } from './values.js';

const settings = z.object({
  region: z.enum(regions), id: z.string().min(1), secret: z.string().min(1),
  encryptionKey: z.string().regex(/^[a-f0-9]{64}$/),
});
type Settings = z.infer<typeof settings>;
type Region = Settings['region'];
const hosts: Record<Region, string> = {
  sandbox: 'https://sandbox-api.dexcom.com', us: 'https://api.dexcom.com',
  eu: 'https://api.dexcom.eu', jp: 'https://api.dexcom.jp',
};
const callback = 'https://resalecommunity.store/fuel-private/dexcom/callback';
const credentialsSchema = z.object({ access: z.string().min(1), refresh: z.string().min(1), expires: z.number().int() });
type Credentials = z.infer<typeof credentialsSchema>;
const issuedToken = z.object({
  access_token: z.string().min(1), refresh_token: z.string().min(1), expires_in: z.number().int().positive(),
});
const egvs = z.object({ userId: z.string().min(1), records: z.array(z.object({
  systemTime: z.string(), value: z.number().nullable(), unit: z.string(),
  trend: z.string().max(50).nullish(), trendRate: z.number().nullish(), rateUnit: z.string().optional(),
  status: z.string().nullish(),
})) });
const dataRange = z.object({ egvs: z.object({ start: z.object({ systemTime: z.string() }), end: z.object({ systemTime: z.string() }) }).nullish() });

export function dexcomSettings() {
  const { DEXCOM_REGION, DEXCOM_CLIENT_ID, DEXCOM_CLIENT_SECRET, DEXCOM_ENCRYPTION_KEY } = process.env;
  if (!DEXCOM_REGION) return undefined;
  return settings.parse({ region: DEXCOM_REGION, id: DEXCOM_CLIENT_ID, secret: DEXCOM_CLIENT_SECRET, encryptionKey: DEXCOM_ENCRYPTION_KEY });
}

function seal(config: Settings, credentials: Credentials) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(config.encryptionKey, 'hex'), iv);
  cipher.setAAD(Buffer.from('fuel/dexcom/' + config.region));
  const data = Buffer.concat([cipher.update(JSON.stringify(credentials)), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map(value => value.toString('base64url')).join('.');
}
function unseal(config: Settings, encoded: string) {
  const [iv, tag, data] = encoded.split('.').map(value => Buffer.from(value, 'base64url'));
  if (!iv || !tag || !data || iv.length !== 12 || tag.length !== 16) throw new Error('Invalid Dexcom token envelope.');
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(config.encryptionKey, 'hex'), iv);
  decipher.setAAD(Buffer.from('fuel/dexcom/' + config.region));
  decipher.setAuthTag(tag);
  return credentialsSchema.parse(JSON.parse(Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')));
}
const lock = (tx: Transaction) => tx.execute(sql`select pg_advisory_xact_lock(7, 1)`);

class ProviderError extends Error {
  constructor(readonly status: number) { super('Dexcom request failed.'); }
}

export function createDexcom(db: Database, config: Settings, transport = fetch) {
  async function request(path: string, options: RequestInit) {
    const response = await transport(hosts[config.region] + path, {
      ...options, redirect: 'error', signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new ProviderError(response.status);
    return response.json() as Promise<unknown>;
  }

  async function exchange(grant: Record<string, string>) {
    const result = issuedToken.parse(await request('/v3/oauth2/token', { method: 'POST',
      body: new URLSearchParams({ ...grant, client_id: config.id, client_secret: config.secret }),
    }));
    return { access: result.access_token, refresh: result.refresh_token, expires: Date.now() + 1000 * result.expires_in };
  }

  async function activeCredential(force = false) {
    return db.transaction(async (tx) => {
      await lock(tx);
      const [row] = await tx.select().from(dexcomConnections).where(eq(dexcomConnections.region, config.region));
      if (!row) return null;
      const credential = unseal(config, row.credential);
      if (!force && credential.expires > Date.now() + 60_000) return { credential, envelope: row.credential, lastSync: row.last_sync_at };
      const refreshed = await exchange({ grant_type: 'refresh_token', refresh_token: credential.refresh });
      const envelope = seal(config, refreshed);
      await tx.update(dexcomConnections).set({ credential: envelope }).where(eq(dexcomConnections.region, config.region));
      return { credential: refreshed, envelope, lastSync: row.last_sync_at };
    });
  }

  async function sync(days?: number, force = false) {
    const active = await activeCredential(force);
    if (!active) return { connected: false, inserted: 0 };
    const headers = { Authorization: 'Bearer ' + active.credential.access };
    const format = (value: number) => new Date(value).toISOString().slice(0, 19);
    try {
      const now = Date.now();
      let start = Math.max(+(active.lastSync ?? 0) - 36 * hour, now - 90 * day);
      let end = now;
      if (!active.lastSync || days) {
        const range = dataRange.parse(await request('/v3/users/self/dataRange', { headers })).egvs;
        if (!range) return { connected: true, inserted: 0 };
        end = Math.min(now, +readingTime(range.end.systemTime, 'UTC') + 1_000);
        start = Math.max(+readingTime(range.start.systemTime, 'UTC'), end - (days ?? 7) * day);
      }
      const rows: Reading[] = [];
      let subjectHash: string | null = null;
      const source = config.region === 'sandbox' ? 'dexcom_sandbox' : 'dexcom_api';
      for (let cursor = start; cursor < end; cursor += 29 * day) {
        const query = new URLSearchParams({ startDate: format(cursor), endDate: format(Math.min(end, cursor + 29 * day)) });
        const response = egvs.parse(await request('/v3/users/self/egvs?' + query, { headers }));
        const subject = createHash('sha256').update(response.userId).digest('hex');
        if (subjectHash && subject !== subjectHash) throw new Error('Dexcom account changed during sync.');
        subjectHash = subject;
        for (const row of response.records) {
          if (row.value == null || row.status === 'low' || row.status === 'high' || !['mg/dL','mmol/L'].includes(row.unit)) continue;
          const mgdl = toMgdl(row.value, row.unit === 'mg/dL' ? 'mg/dL' : 'mmol/L');
          if (mgdl < 40 || mgdl > 400) continue;
          rows.push({
            ts: readingTime(row.systemTime, 'UTC'), mgdl, source, trend: row.trend ?? null,
            trend_rate: row.trendRate == null ? null : row.rateUnit === 'mg/dL/min' ? row.trendRate
              : row.rateUnit === 'mmol/L/min' ? row.trendRate * mgPerMmol : null,
          });
        }
      }
      return db.transaction(async (tx) => {
        await lock(tx);
        const [current] = await tx.select().from(dexcomConnections).where(eq(dexcomConnections.region, config.region));
        if (current?.credential !== active.envelope) return { connected: Boolean(current), inserted: 0 };
        if (current.subject_hash && subjectHash && current.subject_hash !== subjectHash) {
          throw new DomainError('conflict', 'Dexcom signed in to another account. Clear the stored Dexcom data before switching accounts.');
        }
        const { inserted } = await storeReadings(tx, rows);
        await tx.update(dexcomConnections).set({ last_sync_at: new Date(now), subject_hash: subjectHash ?? current.subject_hash })
          .where(eq(dexcomConnections.region, config.region));
        return { connected: true, inserted };
      });
    } catch (error) {
      if (!force && error instanceof ProviderError && error.status === 401) return sync(days, true);
      throw error;
    }
  }

  return {
    sync,
    async status() {
      const [row] = await db.select({ last_sync_at: dexcomConnections.last_sync_at }).from(dexcomConnections)
        .where(eq(dexcomConnections.region, config.region));
      return { region: config.region, connected: Boolean(row), last_sync_at: row?.last_sync_at?.toISOString() ?? null };
    },
    authorize(state: string) {
      const query = new URLSearchParams({ client_id: config.id, redirect_uri: callback, response_type: 'code', scope: 'offline_access', state });
      return hosts[config.region] + '/v3/oauth2/login?' + query;
    },
    async complete(code: string) {
      const credential = seal(config, await exchange({ grant_type: 'authorization_code', code, redirect_uri: callback }));
      await db.transaction(async (tx) => {
        await lock(tx);
        if (config.region !== 'sandbox') {
          const [other] = await tx.select({ region: dexcomConnections.region }).from(dexcomConnections)
            .where(sql`\${dexcomConnections.region} <> 'sandbox' and \${dexcomConnections.region} <> \${config.region}`);
          if (other) throw new DomainError('conflict', 'Clear the previous production connection before changing regions.');
        }
        await tx.insert(dexcomConnections).values({ region: config.region, credential })
          .onConflictDoUpdate({ target: dexcomConnections.region, set: { credential, last_sync_at: null } });
      });
    },
  };
}

export async function removePersonalGlucose(db: Database) {
  return db.transaction(async (tx) => {
    await lock(tx);
    await tx.delete(dexcomConnections).where(ne(dexcomConnections.region, 'sandbox'));
    await tx.delete(glucoseReadings).where(ne(glucoseReadings.source, 'dexcom_sandbox'));
  });
}

export async function importPersonalGlucose(db: Database, readings: Reading[]) {
  return db.transaction(async (tx) => {
    await lock(tx);
    return storeReadings(tx, readings);
  });
}
