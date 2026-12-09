import type { ChannelUnread, ReadMarker } from '../domain/reads.js';

/**
 * Read state (#22): each member's read marker in each channel, and the unread counts they give.
 * Markers go with their channel, and everything with the project.
 */
export interface ReadRepository {
  /** The member's marker in the channel, or null while they have marked nothing read there. */
  get(userId: string, channelId: string): Promise<ReadMarker | null>;
  /**
   * Moves the member's marker in `marker`'s channel to its message, unless it stands there or
   * later already, and returns the marker as it is then. Of two moves at once, the later message
   * wins.
   *
   * @throws NotFound `channel_not_found` when the channel went in the meantime
   */
  advance(marker: ReadMarker): Promise<ReadMarker>;
  /**
   * Moves the member's marker in every channel of the project they see (the project's channel,
   * the task threads, their own lane) to its latest message, never backwards. Returns how many
   * moved.
   */
  advanceAll(projectId: string, userId: string, at: Date): Promise<number>;
  /**
   * The member's unread messages (`isUnread`) in each channel they see, across the projects they
   * work in now (not those they are still joining, #94), and how many of those mention them: a
   * row for each channel with any, by `byProjectAndKind`.
   */
  unreadCounts(userId: string): Promise<ChannelUnread[]>;
}
