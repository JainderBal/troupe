import { sql } from 'drizzle-orm';
import {
  check,
  date,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import type { ActorChannel } from '../../../domain/users.js';
import { projectMembers } from './members.js';
import { projects } from './projects.js';
import { users } from './users.js';

/**
 * Each project's kit template (#52), once its owners write one: until then it is Troupe's own, at
 * version 1, so a row starts at version 2.
 */
export const kitTemplates = pgTable(
  'kit_templates',
  {
    projectId: uuid()
      .primaryKey()
      .references(() => projects.id, { onDelete: 'cascade' }),
    autoDmKeyword: text(),
    dmText: text().notNull(),
    pitchCaption: text().notNull(),
    releaseCaption: text().notNull(),
    updatedBy: uuid()
      .notNull()
      .references(() => users.id),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
    version: integer().notNull(),
  },
  (table) => [
    check('kit_templates_version_check', sql`${table.version} >= 2`),
    check(
      'kit_templates_texts_check',
      sql`${table.dmText} <> '' and ${table.pitchCaption} <> '' and ${table.releaseCaption} <> ''`,
    ),
    check(
      'kit_templates_keyword_check',
      sql`${table.autoDmKeyword} is null or ${table.autoDmKeyword} <> ''`,
    ),
  ],
);

/**
 * Each member's own kit (#52), once they change it: their own texts (null for the template's),
 * and their part's post on release day.
 */
export const memberKits = pgTable(
  'member_kits',
  {
    membershipId: uuid()
      .primaryKey()
      .references(() => projectMembers.id, { onDelete: 'cascade' }),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    dmText: text(),
    pitchCaption: text(),
    releaseCaption: text(),
    releasePostUrl: text(),
    releasePostedAt: timestamp({ withTimezone: true }),
    via: text().$type<ActorChannel>().notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    // The project's kits, for release day, and what a deleted project takes with it.
    index('member_kits_project_idx').on(table.projectId),
    check('member_kits_via_check', sql`${table.via} in ('web', 'claude_code')`),
    check(
      'member_kits_texts_check',
      sql`coalesce(${table.dmText}, 'x') <> '' and coalesce(${table.pitchCaption}, 'x') <> '' and coalesce(${table.releaseCaption}, 'x') <> ''`,
    ),
    // A post has its link and its time, or neither; the link is https.
    check(
      'member_kits_release_check',
      sql`(${table.releasePostUrl} is null) = (${table.releasePostedAt} is null) and (${table.releasePostUrl} is null or ${table.releasePostUrl} like 'https://%')`,
    ),
  ],
);

/** Who was reminded of which release day (#52): one reminder per member and day. */
export const releaseReminders = pgTable(
  'release_reminders',
  {
    membershipId: uuid()
      .notNull()
      .references(() => projectMembers.id, { onDelete: 'cascade' }),
    releaseDate: date({ mode: 'string' }).notNull(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    remindedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({
      name: 'release_reminders_pkey',
      columns: [table.membershipId, table.releaseDate],
    }),
    // What a deleted project takes with it.
    index('release_reminders_project_idx').on(table.projectId),
  ],
);
