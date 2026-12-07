import type { ChannelKind, Message } from './chat.js';
import type { TimePosition } from './pagination.js';

/**
 * Read state (#22): how far each member has read each channel they see. A marker names the last
 * message read; everything up to it, by time and then id, is read.
 */
export interface ReadMarker {
  readonly userId: string;
  readonly projectId: string;
  readonly channelId: string;
  /** The last message read. */
  readonly lastReadMessageId: string;
  /** That message's time: with its id, its place in the channel. */
  readonly lastReadMessageAt: Date;
  /** When the marker last moved. */
  readonly updatedAt: Date;
}

/** Where a marker stands in its channel's order. */
export function markerPosition(
  marker: Pick<ReadMarker, 'lastReadMessageAt' | 'lastReadMessageId'>,
): TimePosition {
  return { createdAt: marker.lastReadMessageAt, id: marker.lastReadMessageId };
}

/** Orders places in a channel by time, then id, as Postgres compares `(created_at, id)`. */
export function comparePositions(a: TimePosition, b: TimePosition): number {
  return a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * The marker once its member has read up to `to`'s message: there, unless it stands there or
 * later already. A marker never moves backwards, so a tab left open on an old message does not
 * unread what another tab read since.
 */
export function advancedMarker(current: ReadMarker | null, to: ReadMarker): ReadMarker {
  if (current === null) return to;
  return comparePositions(markerPosition(to), markerPosition(current)) > 0 ? to : current;
}

/**
 * Whether a message is unread for a member: later than their marker, if they have one, and no
 * earlier than they joined the project (what was said before is history, not news). A deleted
 * message is not, nor one they typed themselves in the web app; one their own Claude Code wrote
 * is, since they have not read it yet.
 */
export function isUnread(
  message: Pick<Message, 'id' | 'createdAt' | 'authorId' | 'via' | 'deletedAt'>,
  reader: {
    readonly userId: string;
    readonly joinedAt: Date;
    readonly marker: TimePosition | null;
  },
): boolean {
  return (
    message.deletedAt === null &&
    !(message.authorId === reader.userId && message.via === 'web') &&
    message.createdAt.getTime() >= reader.joinedAt.getTime() &&
    (reader.marker === null || comparePositions(message, reader.marker) > 0)
  );
}

/** A channel's unread messages for one member, and how many of those mention them. */
export interface ChannelUnread {
  readonly projectId: string;
  readonly channelId: string;
  readonly kind: ChannelKind;
  readonly taskId: string | null;
  readonly unread: number;
  readonly mentions: number;
}

/** The order unread counts are listed in: the project's channel, the lane, then threads. */
export const CHANNEL_KIND_ORDER: Readonly<Record<ChannelKind, number>> = {
  project: 0,
  lane: 1,
  task: 2,
};

/** By project, then kind in `CHANNEL_KIND_ORDER`, then channel id. */
export function byProjectAndKind(a: ChannelUnread, b: ChannelUnread): number {
  if (a.projectId !== b.projectId) return a.projectId < b.projectId ? -1 : 1;
  const kind = CHANNEL_KIND_ORDER[a.kind] - CHANNEL_KIND_ORDER[b.kind];
  if (kind !== 0) return kind;
  return a.channelId < b.channelId ? -1 : a.channelId > b.channelId ? 1 : 0;
}

/** How many messages are unread, and how many of those mention the member. */
export interface UnreadCount {
  readonly unread: number;
  readonly mentions: number;
}

/** A project's unread channels, with their sum. */
export interface ProjectUnread extends UnreadCount {
  readonly projectId: string;
  readonly channels: readonly ChannelUnread[];
}

/** A member's unread messages across their projects: what badges and the tab title show. */
export interface UnreadSummary extends UnreadCount {
  readonly projects: readonly ProjectUnread[];
}

/** Groups channels' unread counts by project, in `byProjectAndKind` order, with the sums. */
export function summarizeUnread(channels: readonly ChannelUnread[]): UnreadSummary {
  const byProject = new Map<string, ChannelUnread[]>();
  for (const channel of [...channels].sort(byProjectAndKind)) {
    const list = byProject.get(channel.projectId) ?? [];
    list.push(channel);
    byProject.set(channel.projectId, list);
  }
  const projects = [...byProject].map(([projectId, list]) => ({
    projectId,
    ...sum(list),
    channels: list,
  }));
  return { ...sum(projects), projects };
}

function sum(counts: readonly UnreadCount[]): UnreadCount {
  return counts.reduce(
    (total, count) => ({
      unread: total.unread + count.unread,
      mentions: total.mentions + count.mentions,
    }),
    { unread: 0, mentions: 0 },
  );
}
