import { InvalidState, Validation } from './errors.js';
import type { Audience, EventChannel } from './events.js';
import type { OwnedResource } from './policies.js';
import { checkHandle } from './profiles.js';
import { cleanText, textLength } from './text.js';
import { nextVersion } from './versioning.js';

/**
 * Chat (#21). Every project has one group channel, a thread for each task, and a lane for each
 * member: a private channel where they, and their own Claude Code, work on their part.
 */
export const CHANNEL_KINDS = ['project', 'task', 'lane'] as const;
export type ChannelKind = (typeof CHANNEL_KINDS)[number];

export interface Channel {
  readonly id: string;
  readonly projectId: string;
  readonly kind: ChannelKind;
  /** The task whose thread it is: set exactly for task channels. */
  readonly taskId: string | null;
  /** The member whose lane it is: set exactly for lanes. */
  readonly ownerId: string | null;
  readonly createdAt: Date;
  /** When its latest message was posted; null while it has none. */
  readonly lastMessageAt: Date | null;
}

/**
 * Whether a member of the channel's project may see it: everyone sees the project's channel and
 * its task threads, and a lane only its own member (owners included: nobody reads another's lane).
 */
export function canSeeChannel(channel: Pick<Channel, 'kind' | 'ownerId'>, userId: string): boolean {
  return channel.kind !== 'lane' || channel.ownerId === userId;
}

/** Who a channel's events go to: the project's members, or a lane's member alone. */
export function channelAudience(channel: Pick<Channel, 'kind' | 'ownerId'>): Audience {
  return channel.kind === 'lane'
    ? { kind: 'users', userIds: [channel.ownerId!] }
    : { kind: 'members' };
}

export const MAX_MESSAGE_LENGTH = 4_000;
export const MAX_MENTIONS = 20;
/** Files and links (#24) one message may carry. */
export const MAX_MESSAGE_ATTACHMENTS = 10;

export interface Message {
  readonly id: string;
  readonly projectId: string;
  readonly channelId: string;
  /** Who wrote it; null for a message Troupe posted itself. */
  readonly authorId: string | null;
  /** Markdown, empty once deleted. */
  readonly body: string;
  /** The members it mentions, by user id, in the order they first appear; none once deleted. */
  readonly mentions: readonly string[];
  /**
   * The files and links (#24) it carries, by asset id, as posted; none once deleted. An asset
   * deleted since stays listed here but is gone from the message.
   */
  readonly assetIds: readonly string[];
  /** How it was written: on the web, by the author's own Claude Code, or by Troupe. */
  readonly via: EventChannel;
  readonly createdAt: Date;
  readonly editedAt: Date | null;
  readonly deletedAt: Date | null;
  /** Who deleted it: its author, or an owner moderating. */
  readonly deletedBy: string | null;
  readonly version: number;
}

function messageInvalid(code: string, message: string): Validation {
  return new Validation('message_invalid', message, [{ path: 'body', code, message }]);
}

/**
 * Checks a message's body: Markdown, cleaned of invisible characters with its line breaks kept.
 * It may be empty only on a message that carries files or links.
 *
 * @throws Validation `message_invalid` (`body_empty`, `body_too_long`)
 */
export function parseMessageBody(input: string, attachments = 0): string {
  const body = cleanText(input);
  if (body === '' && attachments === 0) {
    throw messageInvalid('body_empty', 'Write something to send.');
  }
  if (textLength(body) > MAX_MESSAGE_LENGTH) {
    throw messageInvalid(
      'body_too_long',
      `A message has at most ${MAX_MESSAGE_LENGTH.toLocaleString('en')} characters.`,
    );
  }
  return body;
}

/**
 * The assets a message is posted with: each once, in the order given, at most
 * `MAX_MESSAGE_ATTACHMENTS`. Whether each is a file or link of the project is the service's
 * question.
 *
 * @throws Validation `message_invalid` (`too_many_attachments`)
 */
export function messageAssetIds(input: readonly string[]): string[] {
  const ids = [...new Set(input)];
  if (ids.length > MAX_MESSAGE_ATTACHMENTS) {
    throw new Validation('message_invalid', 'Too many files and links for one message.', [
      {
        path: 'assetIds',
        code: 'too_many_attachments',
        message: `A message carries at most ${MAX_MESSAGE_ATTACHMENTS} files and links.`,
      },
    ]);
  }
  return ids;
}

/** Code, where an `@` is no mention: fenced blocks, then inline spans. */
const CODE = /```[\s\S]*?```|`[^`\n]*`/g;
/** `@` and what may be a handle, not inside a word or an email address. */
const MENTION = /(?<![\p{L}\p{N}_.@])@([\p{L}\p{N}_.]+)/gu;

/**
 * The handles a message mentions (`@grace`, `@ada.lovelace`), lowercased, each once, in the order
 * they first appear, and at most `MAX_MENTIONS`. Text in code does not count, nor does a handle
 * nobody could have. Whether each one names a member is the service's question.
 */
export function mentionedHandles(body: string): string[] {
  const handles: string[] = [];
  for (const [, candidate = ''] of body.replace(CODE, ' ').matchAll(MENTION)) {
    // A sentence may end right after a handle: "thanks @grace."
    const checked = checkHandle(candidate.replace(/\.+$/, ''));
    if (checked.ok && !handles.includes(checked.handle)) handles.push(checked.handle);
    if (handles.length === MAX_MENTIONS) break;
  }
  return handles;
}

/** Whom a message belongs to under an `own` grant: its author (a system message is nobody's). */
export function messageOwnership(message: Pick<Message, 'authorId'>): OwnedResource {
  return { createdBy: message.authorId ?? 'system' };
}

/** @throws InvalidState `message_deleted` */
export function assertNotDeleted(message: Pick<Message, 'deletedAt'>): void {
  if (message.deletedAt !== null) {
    throw new InvalidState('message_deleted', 'This message was deleted.');
  }
}

/**
 * The message as its author rewrote it, with the mentions of its new body.
 *
 * @throws InvalidState `message_deleted`
 */
export function editedMessage(
  message: Message,
  body: string,
  mentions: readonly string[],
  at: Date,
): Message {
  assertNotDeleted(message);
  return { ...message, body, mentions, editedAt: at, version: nextVersion(message.version) };
}

/**
 * The message once deleted: its words, mentions and attachments gone, who deleted it and when
 * kept. The files and links themselves stay the project's.
 */
export function deletedMessage(message: Message, by: string, at: Date): Message {
  return {
    ...message,
    body: '',
    mentions: [],
    assetIds: [],
    deletedAt: at,
    deletedBy: by,
    version: nextVersion(message.version),
  };
}
