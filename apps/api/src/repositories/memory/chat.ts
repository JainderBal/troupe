import type { Channel, Message } from '../../domain/chat.js';
import type { Task } from '../../domain/tasks.js';
import {
  type ChatRepository,
  type MessagePosition,
  type MessageQuery,
  messageNotFound,
  newestFirst,
  type TaskThread,
} from '../chat.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

/** Whether two channels are the same one, as the unique indexes in Postgres decide. */
function sameChannel(a: Channel, b: Channel): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case 'project':
      return a.projectId === b.projectId;
    case 'lane':
      return a.projectId === b.projectId && a.ownerId === b.ownerId;
    case 'task':
      return a.taskId === b.taskId;
  }
}

/** The most recently posted in first; ties by id, highest first, as Postgres orders them. */
function recentFirst(a: Channel, b: Channel): number {
  const time = (b.lastMessageAt?.getTime() ?? 0) - (a.lastMessageAt?.getTime() ?? 0);
  return time || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}

function olderThan(message: Message, position: MessagePosition): boolean {
  const time = message.createdAt.getTime() - position.createdAt.getTime();
  return time < 0 || (time === 0 && message.id < position.id);
}

export class MemoryChatRepository implements ChatRepository {
  readonly #channels: MemoryTable<Channel>;
  readonly #messages: MemoryTable<Message>;
  readonly #tasks: MemoryTable<Task>;

  constructor(store: MemoryStore) {
    this.#channels = new MemoryTable(store, 'channels');
    this.#messages = new MemoryTable(store, 'messages');
    this.#tasks = new MemoryTable(store, 'tasks');
  }

  ensureChannel(channel: Channel): Promise<Channel> {
    const stored = this.#channels.all().find((row) => sameChannel(row, channel));
    if (stored !== undefined) return Promise.resolve(stored);
    this.#channels.insert(channel);
    return Promise.resolve(this.#channels.get(channel.id)!);
  }

  getChannel(projectId: string, id: string): Promise<Channel | null> {
    const channel = this.#channels.get(id);
    return Promise.resolve(channel?.projectId === projectId ? channel : null);
  }

  listTaskThreads(projectId: string, limit: number): Promise<TaskThread[]> {
    const threads = this.#channels
      .all()
      .filter(
        (channel) =>
          channel.projectId === projectId &&
          channel.kind === 'task' &&
          channel.lastMessageAt !== null,
      )
      .sort(recentFirst)
      .flatMap((channel) => {
        const task = this.#tasks.get(channel.taskId!);
        return task === null ? [] : [{ channel, taskTitle: task.title }];
      });
    return Promise.resolve(threads.slice(0, limit));
  }

  insertMessage(message: Message): Promise<void> {
    this.#messages.insert(message);
    const channel = this.#channels.get(message.channelId);
    const latest = channel?.lastMessageAt?.getTime() ?? -Infinity;
    if (channel !== null && latest < message.createdAt.getTime()) {
      this.#channels.update({ ...channel, lastMessageAt: message.createdAt });
    }
    return Promise.resolve();
  }

  getMessage(channelId: string, id: string): Promise<Message | null> {
    const message = this.#messages.get(id);
    return Promise.resolve(message?.channelId === channelId ? message : null);
  }

  messagesBy(authorId: string): Promise<Message[]> {
    return Promise.resolve(
      this.#messages
        .all()
        .filter((message) => message.authorId === authorId && message.deletedAt === null)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1)),
    );
  }

  findMessages(projectId: string, ids: readonly string[]): Promise<Message[]> {
    return Promise.resolve(
      this.#messages
        .all()
        .filter((message) => message.projectId === projectId && ids.includes(message.id)),
    );
  }

  updateMessage(message: Message): Promise<void> {
    if (this.#messages.get(message.id)?.channelId !== message.channelId) {
      return Promise.reject(messageNotFound());
    }
    this.#messages.update(message);
    return Promise.resolve();
  }

  listMessages(channelId: string, query: MessageQuery): Promise<Message[]> {
    const { before, limit } = query;
    return Promise.resolve(
      this.#messages
        .all()
        .filter(
          (message) =>
            message.channelId === channelId && (before === null || olderThan(message, before)),
        )
        .sort(newestFirst)
        .slice(0, limit + 1),
    );
  }
}
