import { boolean, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export const testOAuthClients = pgTable('test_oauth_clients', {
  id: uuid().defaultRandom().primaryKey(),
  auth_method: text().notNull(),
  secret_hash: text(),
  expires_at: timestamp({ withTimezone: true }).notNull(),
}, (table) => [index('test_oauth_client_expiry').on(table.expires_at)]);

export const testOAuthRequests = pgTable('test_oauth_requests', {
  id: uuid().defaultRandom().primaryKey(),
  client_id: uuid().notNull().references(() => testOAuthClients.id, { onDelete: 'cascade' }),
  redirect_uri: text().notNull(),
  state: text(),
  challenge: text().notNull(),
  browser_hash: text().notNull(),
  approved: boolean().default(false).notNull(),
  code_hash: text().unique(),
  expires_at: timestamp({ withTimezone: true }).notNull(),
}, (table) => [index('test_oauth_request_expiry').on(table.expires_at)]);

export const testOAuthTokens = pgTable('test_oauth_tokens', {
  id: uuid().defaultRandom().primaryKey(),
  client_id: uuid().notNull().references(() => testOAuthClients.id, { onDelete: 'cascade' }),
  access_hash: text().notNull().unique(),
  refresh_hash: text().notNull().unique(),
  access_expires_at: timestamp({ withTimezone: true }).notNull(),
  refresh_expires_at: timestamp({ withTimezone: true }).notNull(),
}, (table) => [index('test_oauth_refresh_expiry').on(table.refresh_expires_at)]);
