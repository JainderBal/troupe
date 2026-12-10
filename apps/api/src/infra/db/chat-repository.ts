import { and, asc, desc, eq, inArray, isNotNull, isNull, type SQL, sql } from 'drizzle-orm';
import type { Channel, Message } from '../../domain/chat.js';
import {
  type ChatRepository,
  type MessageQuery,
  messageNotFound,
  type TaskThread,
} from '../../repositories/chat.js';
import { channels, messages } from './schema/chat.js';
import { tasks } from './schema/tasks.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

type ChannelRow = typeof channels.$inferSelect;
type MessageRow = typeof messages.$inferSelect;

function toChannel(row: ChannelRow): Channel {
  return {
    id: row.id,
    projectId: row.projectId,
    kind: row.kind,
    taskId: row.taskId,
    ownerId: row.ownerId,
    createdAt: row.createdAt,
    lastMessageAt: row.lastMessageAt,
  };
}

function toMessage(row: MessageRow): Message {
  return {
    id: row.id,
    projectId: row.projectId,
    channelId: row.channelId,
    authorId: row.authorId,
    body: row.body,
    mentions: row.mentions,
    assetIds: row.assetIds,
    via: row.via,
    createdAt: row.createdAt,
    editedAt: row.editedAt,
    deletedAt: row.deletedAt,
    deletedBy: row.deletedBy,
    version: row.version,
  };
}

/** What makes a channel the one it is: the key of its kind's unique index. */
function identityOf(channel: Channel): SQL {
  switch (channel.kind) {
    case 'project':
      return and(eq(channels.kind, 'project'), eq(channels.projectId, channel.projectId))!;
    case 'lane':
      return and(
        eq(channels.kind, 'lane'),
        eq(channels.projectId, channel.projectId),
        eq(channels.ownerId, channel.ownerId!),
      )!;
    case 'task':
      return and(eq(channels.kind, 'task'), eq(channels.taskId, channel.taskId!))!;
  }
}

export class PostgresChatRepository implements ChatRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async ensureChannel(channel: Channel): Promise<Channel> {
    const executor = this.#uow.executor();
    // A channel added at the same time waits this out, and then this adds nothing: read committed
    // reads it next, and a stricter isolation fails to serialize, so the unit runs again.
    const [inserted] = await executor
      .insert(channels)
      .values(channel)
      .onConflictDoNothing()
      .returning();
    if (inserted !== undefined) return toChannel(inserted);
    const [stored] = await executor.select().from(channels).where(identityOf(channel));
    if (stored === undefined) {
      throw new Error(`The ${channel.kind} channel to ensure clashed with one that is gone.`);
    }
    return toChannel(stored);
  }

  async getChannel(projectId: string, id: string): Promise<Channel | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(channels)
      .where(and(eq(channels.projectId, projectId), eq(channels.id, id)));
    return row === undefined ? null : toChannel(row);
  }

  async listTaskThreads(projectId: string, limit: number): Promise<TaskThread[]> {
    const rows = await this.#uow
      .executor()
      .select({ channel: channels, taskTitle: tasks.title })
      .from(channels)
      .innerJoin(tasks, eq(tasks.id, channels.taskId))
      .where(
        and(
          eq(channels.projectId, projectId),
          eq(channels.kind, 'task'),
          isNotNull(channels.lastMessageAt),
        ),
      )
      .orderBy(desc(channels.lastMessageAt), desc(channels.id))
      .limit(limit);
    return rows.map(({ channel, taskTitle }) => ({ channel: toChannel(channel), taskTitle }));
  }

  async insertMessage(message: Message): Promise<void> {
    const executor = this.#uow.executor();
    await executor
      .insert(messages)
      .values({ ...message, mentions: [...message.mentions], assetIds: [...message.assetIds] });
    await executor
      .update(channels)
      .set({
        // greatest() skips a null, so the first message sets it.
        lastMessageAt: sql`greatest(${channels.lastMessageAt}, ${message.createdAt.toISOString()}::timestamptz)`,
      })
      .where(eq(channels.id, message.channelId));
  }

  async getMessage(channelId: string, id: string): Promise<Message | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(messages)
      .where(and(eq(messages.channelId, channelId), eq(messages.id, id)));
    return row === undefined ? null : toMessage(row);
  }

  async messagesBy(authorId: string): Promise<Message[]> {
    const rows = await this.#uow
      .executor()
      .select()
      .from(messages)
      .where(and(eq(messages.authorId, authorId), isNull(messages.deletedAt)))
      .orderBy(asc(messages.createdAt), asc(messages.id));
    return rows.map(toMessage);
  }

  async findMessages(projectId: string, ids: readonly string[]): Promise<Message[]> {
    if (ids.length === 0) return [];
    const rows = await this.#uow
      .executor()
      .select()
      .from(messages)
      .where(and(eq(messages.projectId, projectId), inArray(messages.id, [...ids])));
    return rows.map(toMessage);
  }

  async updateMessage(message: Message): Promise<void> {
    const updated = await this.#uow
      .executor()
      .update(messages)
      .set({
        body: message.body,
        mentions: [...message.mentions],
        assetIds: [...message.assetIds],
        editedAt: message.editedAt,
        deletedAt: message.deletedAt,
        deletedBy: message.deletedBy,
        version: message.version,
      })
      .where(and(eq(messages.channelId, message.channelId), eq(messages.id, message.id)))
      .returning({ id: messages.id });
    if (updated.length === 0) throw messageNotFound();
  }

  async listMessages(channelId: string, query: MessageQuery): Promise<Message[]> {
    const { before, limit } = query;
    const conditions: SQL[] = [eq(messages.channelId, channelId)];
    if (before !== null) {
      conditions.push(
        sql`(${messages.createdAt}, ${messages.id}) < (${before.createdAt.toISOString()}::timestamptz, ${before.id}::uuid)`,
      );
    }
    const rows = await this.#uow
      .executor()
      .select()
      .from(messages)
      .where(and(...conditions))
      .orderBy(desc(messages.createdAt), desc(messages.id))
      .limit(limit + 1);
    return rows.map(toMessage);
  }
}
