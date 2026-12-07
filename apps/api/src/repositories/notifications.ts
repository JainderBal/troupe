import type { Notification, NotificationPreference } from '../domain/notifications.js';
import type { TimePosition } from '../domain/pagination.js';

export interface InboxQuery {
  /** Only the notifications not read yet. */
  readonly unreadOnly: boolean;
  /** Where the page resumes: after this notification. */
  readonly before: TimePosition | null;
  readonly limit: number;
}

/**
 * Each person's notifications and their choice of them (#25). The notification consumer writes
 * notifications; only their person reads them.
 */
export interface NotificationRepository {
  /**
   * Adds a notification. Returns false, and adds nothing, when its person already has one from
   * its event: the event was delivered before.
   */
  insert(notification: Notification): Promise<boolean>;
  /** One of the person's notifications; null for anyone else's. */
  get(userId: string, id: string): Promise<Notification | null>;
  /** The person's notifications, newest first (ties by id, highest first), up to `limit + 1`. */
  list(userId: string, query: InboxQuery): Promise<Notification[]>;
  countUnread(userId: string): Promise<number>;
  /**
   * Marks one notification read at `at`, unless it was read already. Returns false when the
   * person has no such notification.
   */
  markRead(userId: string, id: string, at: Date): Promise<boolean>;
  /**
   * Marks read every unread notification of the person, or only those up to `upTo` (it
   * included). Returns how many it marked.
   */
  markAllRead(userId: string, upTo: TimePosition | null, at: Date): Promise<number>;
  /** Deletes a person's notifications about one project. Returns how many. */
  deleteForMember(projectId: string, userId: string): Promise<number>;
  /** Deletes a person's notifications, and their preferences. Returns how many notifications. */
  deleteForUser(userId: string): Promise<number>;
  /** Deletes notifications about what happened before `before`. Returns how many. */
  purgeBefore(before: Date): Promise<number>;
  /** The preferences the person saved, in no order; a type they never changed has none. */
  preferences(userId: string): Promise<NotificationPreference[]>;
  /** Saves the person's choice for each type given, leaving the other types as they are. */
  savePreferences(
    userId: string,
    preferences: readonly NotificationPreference[],
    at: Date,
  ): Promise<void>;
}
