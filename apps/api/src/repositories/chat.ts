import type { Channel, Message } from '../domain/chat.js';
import { NotFound } from '../domain/errors.js';

/** The same answer for a channel that does not exist and a lane that is someone else's. */
export function channelNotFound(): NotFound {
  return new NotFound('channel_not_found', 'Channel not found.');
}

export function messageNotFound(): NotFound {
  return new NotFound('message_not_found', 'Message not found.');
}

/** A task's thread, with the task's title to name it by. */
export interface TaskThread {
  readonly channel: Channel;
  readonly taskTitle: string;
}

/** Where a page of messages resumes: after (so before in time) the message with this time and id. */
export interface MessagePosition {
  readonly createdAt: Date;
  readonly id: string;
}

export interface MessageQuery {
  readonly before: MessagePosition | null;
  readonly limit: number;
}

/**
 * Chat (#21): channels and their messages. Channels come into being when first needed: the
 * project's channel and each member's lane as members open the chat, a task's thread as someone
 * opens it. A task's thread goes with its task; everything goes with the project.
 */
export interface ChatRepository {
  /**
   * The project's channel, the member's lane, or the task's thread that `channel` describes: the
   * stored one, or `channel` itself, added, while there is none. Callers at the same time all get
   * the same channel.
   */
  ensureChannel(channel: Channel): Promise<Channel>;
  getChannel(projectId: string, id: string): Promise<Channel | null>;
  /**
   * The project's task threads that have messages, with their tasks' titles: the most recently
   * posted in first (ties by id, highest first), up to `limit`.
   */
  listTaskThreads(projectId: string, limit: number): Promise<TaskThread[]>;
  /** Adds a message, and makes it its channel's latest unless a later one is there already. */
  insertMessage(message: Message): Promise<void>;
  /** A message of the channel, deleted or not. */
  getMessage(channelId: string, id: string): Promise<Message | null>;
  /** The project's messages with these ids, in any of its channels, deleted or not (#29). */
  findMessages(projectId: string, ids: readonly string[]): Promise<Message[]>;
  /** The messages the person wrote and hasn't deleted, in every project, oldest first (#58). */
  messagesBy(authorId: string): Promise<Message[]>;
  /** @throws NotFound `message_not_found` */
  updateMessage(message: Message): Promise<void>;
  /**
   * A channel's messages, deleted ones included, newest first (ties by id, highest first), from
   * just before `before`, up to `limit + 1`.
   */
  listMessages(channelId: string, query: MessageQuery): Promise<Message[]>;
}

/** Newest first; ties by id, highest first, as Postgres orders them. */
export function newestFirst(a: Message, b: Message): number {
  return b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}
