import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { ChannelKind } from '../../../domain/chat.js';
import type { EventChannel } from '../../../domain/events.js';
import { versionColumn } from '../columns.js';
import { projects } from './projects.js';
import { tasks } from './tasks.js';
import { users } from './users.js';

/**
 * Chat channels (#21): one for the project, one thread for each task that someone opened, and a
 * private lane for each member who opened the chat. A unique index for each kind keeps them one
 * each, so callers ensuring a channel at the same time end up with the same one.
 *
 * Every cascade into and out of it reads an index: `channels_scope_key` leads with the project
 * (and is what messages and read markers reference, so they stay in their channel's project), and
 * `channels_task_key` holds every task id, as only threads have one.
 */
export const channels = pgTable(
  'channels',
  {
    id: uuid().primaryKey(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    kind: text().$type<ChannelKind>().notNull(),
    /** The task whose thread it is, which it goes with. */
    taskId: uuid().references(() => tasks.id, { onDelete: 'cascade' }),
    /** The member whose lane it is. */
    ownerId: uuid().references(() => users.id),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    /** Kept by every post, so lists sort by it without reading messages. */
    lastMessageAt: timestamp({ withTimezone: true }),
  },
  (table) => [
    uniqueIndex('channels_project_key')
      .on(table.projectId)
      .where(sql`${table.kind} = 'project'`),
    uniqueIndex('channels_lane_key')
      .on(table.projectId, table.ownerId)
      .where(sql`${table.kind} = 'lane'`),
    uniqueIndex('channels_task_key').on(table.taskId),
    unique('channels_scope_key').on(table.projectId, table.id),
    // The project's task threads that people talk in, the most recently active first. Ascending,
    // read backwards: that is exactly `order by last_message_at desc, id desc`.
    index('channels_threads_idx')
      .on(table.projectId, table.lastMessageAt, table.id)
      .where(sql`${table.kind} = 'task' and ${table.lastMessageAt} is not null`),
    check('channels_kind_check', sql`${table.kind} in ('project', 'task', 'lane')`),
    check('channels_task_check', sql`(${table.kind} = 'task') = (${table.taskId} is not null)`),
    check('channels_lane_check', sql`(${table.kind} = 'lane') = (${table.ownerId} is not null)`),
  ],
);

/**
 * Chat messages (#21), going with their channel. A deleted message stays, without its words or
 * mentions, so a conversation keeps its shape; who deleted it and when stay with it. Its project
 * and channel reference the channel together, so it is always in its channel's project and goes
 * with it, through `messages_channel_idx`.
 */
export const messages = pgTable(
  'messages',
  {
    id: uuid().primaryKey(),
    projectId: uuid().notNull(),
    channelId: uuid().notNull(),
    /** Null for a message Troupe posted itself. */
    authorId: uuid().references(() => users.id),
    body: text().notNull(),
    /** The members it mentions, by user id. */
    mentions: uuid().array().notNull(),
    /**
     * The files and links it carries (#24), by asset id, as posted. Like mentions, they are not
     * foreign keys: an asset deleted since is simply gone from the message.
     */
    assetIds: uuid()
      .array()
      .notNull()
      .default(sql`'{}'`),
    via: text().$type<EventChannel>().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    editedAt: timestamp({ withTimezone: true }),
    deletedAt: timestamp({ withTimezone: true }),
    deletedBy: uuid().references(() => users.id),
    version: versionColumn(),
  },
  (table) => [
    // A channel's messages, newest first, read backwards like the threads' index.
    index('messages_channel_idx').on(table.channelId, table.createdAt, table.id),
    // A person's own messages, for their export and for deleting them with their account (#58).
    index('messages_author_idx').on(table.authorId, table.createdAt, table.id),
    foreignKey({
      name: 'messages_channel_fk',
      columns: [table.projectId, table.channelId],
      foreignColumns: [channels.projectId, channels.id],
    }).onDelete('cascade'),
    check('messages_via_check', sql`${table.via} in ('web', 'claude_code', 'system')`),
    check('messages_author_check', sql`(${table.authorId} is null) = (${table.via} = 'system')`),
    // A message says something or carries something; a deleted one, neither.
    check(
      'messages_deleted_check',
      sql`(${table.deletedAt} is null) = (${table.deletedBy} is null) and (${table.deletedAt} is not null or ${table.body} <> '' or cardinality(${table.assetIds}) > 0) and (${table.deletedAt} is null or (${table.body} = '' and cardinality(${table.mentions}) = 0 and cardinality(${table.assetIds}) = 0))`,
    ),
    check('messages_version_check', sql`${table.version} >= 1`),
  ],
);
