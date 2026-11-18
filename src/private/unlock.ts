import { scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from '../db/connect.js';
import { ownerUnlock } from '../db/schema.js';
import { credentialMatches, hashCredential } from '../spike/oauth.js';

export const ownerKey = z.string().regex(/^[a-f0-9]{64}$/);
export const ownerPassword = z.string().regex(/^\d{6}$/);
const passwordHash = z.string().regex(/^[a-f0-9]{32}:[a-f0-9]{64}$/);
const derive = promisify(scrypt);
const attemptLimit = 5;
const attemptWindow = 15 * 60;
const oneDay = 86_400;

export function createUnlock(db: Database, keyHash: string, stored = process.env.FUEL_OWNER_PASSWORD_HASH) {
  const envelope = stored ? passwordHash.parse(stored) : null;
  const [salt, digest] = envelope?.split(':') ?? [];

  return {
    usesPassword: Boolean(envelope),
    maxAge: envelope ? 14 * oneDay : oneDay / 2,
    sessionHash: (token: string) => hashCredential(envelope ? `${envelope}:${token}` : token),
    async verify(value: unknown): Promise<{ accepted: boolean; retryAfter?: number }> {
      if (!envelope) {
        const key = ownerKey.safeParse(value);
        return { accepted: key.success && credentialMatches(key.data, keyHash) };
      }
      const password = ownerPassword.safeParse(value);
      if (!password.success) return { accepted: false };

      return db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(63, 1)`);
        const [previous] = await tx.select().from(ownerUnlock).where(eq(ownerUnlock.id, 'owner'));
        const now = Date.now();
        const active = previous && +previous.expires_at > now ? previous : null;
        if (active && active.attempts >= attemptLimit) {
          return { accepted: false, retryAfter: Math.ceil((+active.expires_at - now) / 1000) };
        }
        const derived = await derive(`${password.data}:${keyHash}`, Buffer.from(salt!, 'hex'), 32) as Buffer;
        if (timingSafeEqual(derived, Buffer.from(digest!, 'hex'))) {
          if (previous) await tx.delete(ownerUnlock).where(eq(ownerUnlock.id, 'owner'));
          return { accepted: true };
        }
        const attempts = (active?.attempts ?? 0) + 1;
        const expires_at = active?.expires_at ?? new Date(now + attemptWindow * 1000);
        await tx.insert(ownerUnlock).values({ id: 'owner', attempts, expires_at })
          .onConflictDoUpdate({ target: ownerUnlock.id, set: { attempts, expires_at } });
        return { accepted: false, ...(attempts >= attemptLimit ? { retryAfter: Math.ceil((+expires_at - now) / 1000) } : {}) };
      });
    },
  };
}
