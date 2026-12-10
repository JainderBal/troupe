import { type Channel, canSeeChannel, type Message } from '../../domain/chat.js';
import { inWorkspace } from '../../domain/policies.js';
import type { Membership } from '../../domain/projects.js';
import {
  advancedMarker,
  byProjectAndKind,
  type ChannelUnread,
  isUnread,
  markerPosition,
  type ReadMarker,
} from '../../domain/reads.js';
import { channelNotFound, newestFirst } from '../chat.js';
import type { ReadRepository } from '../reads.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

/** A marker, keyed by its member and channel as in Postgres. */
interface MarkerRow {
  readonly id: string;
  readonly projectId: string;
  readonly marker: ReadMarker;
}

function keyOf(userId: string, channelId: string): string {
  return `${userId}:${channelId}`;
}

export class MemoryReadRepository implements ReadRepository {
  readonly #markers: MemoryTable<MarkerRow>;
  readonly #channels: MemoryTable<Channel>;
  readonly #messages: MemoryTable<Message>;
  readonly #memberships: MemoryTable<Membership>;

  constructor(store: MemoryStore) {
    this.#markers = new MemoryTable(store, 'channel_reads');
    this.#channels = new MemoryTable(store, 'channels');
    this.#messages = new MemoryTable(store, 'messages');
    this.#memberships = new MemoryTable(store, 'project_members');
  }

  get(userId: string, channelId: string): Promise<ReadMarker | null> {
    return Promise.resolve(this.#markers.get(keyOf(userId, channelId))?.marker ?? null);
  }

  advance(marker: ReadMarker): Promise<ReadMarker> {
    if (this.#channels.get(marker.channelId) === null) return Promise.reject(channelNotFound());
    return Promise.resolve(this.#advance(marker));
  }

  advanceAll(projectId: string, userId: string, at: Date): Promise<number> {
    let moved = 0;
    const channels = this.#channels
      .all()
      .filter((channel) => channel.projectId === projectId && canSeeChannel(channel, userId));
    for (const channel of channels) {
      const latest = this.#messages
        .all()
        .filter((message) => message.channelId === channel.id)
        .sort(newestFirst)[0];
      if (latest === undefined) continue;
      const before = this.#markers.get(keyOf(userId, channel.id))?.marker ?? null;
      const after = this.#advance({
        userId,
        projectId,
        channelId: channel.id,
        lastReadMessageId: latest.id,
        lastReadMessageAt: latest.createdAt,
        updatedAt: at,
      });
      if (before === null || before.lastReadMessageId !== after.lastReadMessageId) moved += 1;
    }
    return Promise.resolve(moved);
  }

  unreadCounts(userId: string): Promise<ChannelUnread[]> {
    const joined = new Map(
      this.#memberships
        .all()
        .filter(
          (membership) =>
            membership.userId === userId &&
            membership.leftAt === null &&
            inWorkspace(membership.role),
        )
        .map((membership) => [membership.projectId, membership.joinedAt]),
    );
    const counts = this.#channels.all().flatMap((channel) => {
      const joinedAt = joined.get(channel.projectId);
      if (joinedAt === undefined || !canSeeChannel(channel, userId)) return [];
      const marker = this.#markers.get(keyOf(userId, channel.id))?.marker ?? null;
      const reader = {
        userId,
        joinedAt,
        marker: marker === null ? null : markerPosition(marker),
      };
      const unread = this.#messages
        .all()
        .filter((message) => message.channelId === channel.id && isUnread(message, reader));
      if (unread.length === 0) return [];
      return [
        {
          projectId: channel.projectId,
          channelId: channel.id,
          kind: channel.kind,
          taskId: channel.taskId,
          unread: unread.length,
          mentions: unread.filter((message) => message.mentions.includes(userId)).length,
        },
      ];
    });
    return Promise.resolve(counts.sort(byProjectAndKind));
  }

  #advance(marker: ReadMarker): ReadMarker {
    const id = keyOf(marker.userId, marker.channelId);
    const current = this.#markers.get(id)?.marker ?? null;
    const next = advancedMarker(current, marker);
    if (next !== current) {
      const row: MarkerRow = { id, projectId: marker.projectId, marker: next };
      if (!this.#markers.update(row)) this.#markers.insert(row);
    }
    return next;
  }
}
