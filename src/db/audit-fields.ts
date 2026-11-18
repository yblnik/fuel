import { pgEnum, timestamp, uuid } from 'drizzle-orm/pg-core';
import { clients } from '../domain/model.js';

export const client = pgEnum('client', clients);

export function auditFields() {
  return {
    id: uuid().defaultRandom().primaryKey(),
    created_at: timestamp({ withTimezone: true }).defaultNow().notNull(),
    updated_at: timestamp({ withTimezone: true }).defaultNow().notNull(),
    created_by_client: client().notNull(),
  };
}
