import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { projects } from './projects.js';
import { users } from './users.js';

/**
 * Agent tokens (#26): how creators' own Claude Code reaches Troupe. Only a keyed hash of each
 * token is kept, so the table holds nothing anyone could use. A token limited to a project goes
 * with it; widening one to every project would be worse than losing it.
 */
export const agentTokens = pgTable(
  'agent_tokens',
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    projectId: uuid().references(() => projects.id, { onDelete: 'cascade' }),
    prefix: text().notNull(),
    secretHash: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    expiresAt: timestamp({ withTimezone: true }),
    lastUsedAt: timestamp({ withTimezone: true }),
    revokedAt: timestamp({ withTimezone: true }),
  },
  (table) => [
    // How an agent's call finds its token.
    uniqueIndex('agent_tokens_prefix_idx').on(table.prefix),
    // Ascending, read backwards for newest first (§23's Paging).
    index('agent_tokens_user_idx').on(table.userId, table.createdAt, table.id),
    index('agent_tokens_project_idx').on(table.projectId, table.userId),
    // For the purge of tokens that ended a while ago.
    index('agent_tokens_revoked_idx')
      .on(table.revokedAt)
      .where(sql`${table.revokedAt} is not null`),
    index('agent_tokens_expires_idx')
      .on(table.expiresAt)
      .where(sql`${table.expiresAt} is not null`),
    check('agent_tokens_prefix_check', sql`${table.prefix} ~ '^[a-z2-7]{8}$'`),
    check('agent_tokens_hash_check', sql`${table.secretHash} ~ '^[0-9a-f]{64}$'`),
    check('agent_tokens_name_check', sql`char_length(${table.name}) between 1 and 60`),
    check(
      'agent_tokens_lifetime_check',
      sql`${table.expiresAt} is null or ${table.expiresAt} > ${table.createdAt}`,
    ),
  ],
);
