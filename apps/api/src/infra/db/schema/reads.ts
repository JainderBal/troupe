import { foreignKey, pgTable, primaryKey, timestamp, uuid } from 'drizzle-orm/pg-core';
import { channels } from './chat.js';
import { users } from './users.js';

/**
 * Read markers (#22): how far each member has read each channel, by the last message read. A
 * marker references its channel by project and channel together, like a message, so it stays in
 * its channel's project and goes with the channel through the primary key, which leads with it.
 *
 * The message read is a place in the channel (with its time), never joined, so it has no foreign
 * key: messages go only with their channel, which takes the marker too, and a key on it would
 * need an index that every marker move pays for.
 */
export const channelReads = pgTable(
  'channel_reads',
  {
    channelId: uuid().notNull(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    projectId: uuid().notNull(),
    lastReadMessageId: uuid().notNull(),
    /** The last read message's time: with its id, the marker's place in the channel. */
    lastReadMessageAt: timestamp({ withTimezone: true }).notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ name: 'channel_reads_pkey', columns: [table.channelId, table.userId] }),
    foreignKey({
      name: 'channel_reads_channel_fk',
      columns: [table.projectId, table.channelId],
      foreignColumns: [channels.projectId, channels.id],
    }).onDelete('cascade'),
  ],
);
