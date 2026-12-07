import { index, jsonb, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core';
import type { StoredResponse } from '../../../ports/idempotency.js';

/**
 * Idempotency keys (#6): one row per caller (`scope`) and key. `response` is null while the first
 * request runs; afterwards it holds what that request answered, replayed until `expires_at`.
 */
export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    scope: text().notNull(),
    key: text().notNull(),
    fingerprint: text().notNull(),
    claimId: text().notNull(),
    lockedUntil: timestamp({ withTimezone: true }).notNull(),
    response: jsonb().$type<StoredResponse>(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.scope, table.key] }),
    index('idempotency_keys_expires_at_idx').on(table.expiresAt),
  ],
);
