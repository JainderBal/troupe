import type {
  Notification,
  NotificationPreference,
  NotificationType,
} from '../../domain/notifications.js';
import type { TimePosition } from '../../domain/pagination.js';
import type { InboxQuery, NotificationRepository } from '../notifications.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

interface StoredPreference extends NotificationPreference {
  /** `<userId>:<type>`: one row per person and type, like the table's primary key. */
  readonly id: string;
  readonly userId: string;
  readonly updatedAt: Date;
}

/** Newest first; ties by id, highest first, as Postgres orders them. */
function newestFirst(a: Notification, b: Notification): number {
  return b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}

function olderThan(notification: Notification, position: TimePosition): boolean {
  const time = notification.createdAt.getTime() - position.createdAt.getTime();
  return time < 0 || (time === 0 && notification.id < position.id);
}

function preferenceId(userId: string, type: NotificationType): string {
  return `${userId}:${type}`;
}

export class MemoryNotificationRepository implements NotificationRepository {
  readonly #rows: MemoryTable<Notification>;
  readonly #preferences: MemoryTable<StoredPreference>;

  constructor(store: MemoryStore) {
    this.#rows = new MemoryTable(store, 'notifications');
    this.#preferences = new MemoryTable(store, 'notification_prefs');
  }

  insert(notification: Notification): Promise<boolean> {
    const delivered = this.#rows
      .all()
      .some((row) => row.userId === notification.userId && row.eventId === notification.eventId);
    if (delivered) return Promise.resolve(false);
    this.#rows.insert(notification);
    return Promise.resolve(true);
  }

  get(userId: string, id: string): Promise<Notification | null> {
    const row = this.#rows.get(id);
    return Promise.resolve(row?.userId === userId ? row : null);
  }

  list(userId: string, query: InboxQuery): Promise<Notification[]> {
    const { unreadOnly, before, limit } = query;
    return Promise.resolve(
      this.#rows
        .all()
        .filter(
          (row) =>
            row.userId === userId &&
            (!unreadOnly || row.readAt === null) &&
            (before === null || olderThan(row, before)),
        )
        .sort(newestFirst)
        .slice(0, limit + 1),
    );
  }

  countUnread(userId: string): Promise<number> {
    return Promise.resolve(
      this.#rows.all().filter((row) => row.userId === userId && row.readAt === null).length,
    );
  }

  markRead(userId: string, id: string, at: Date): Promise<boolean> {
    const row = this.#rows.get(id);
    if (row?.userId !== userId) return Promise.resolve(false);
    if (row.readAt === null) this.#rows.update({ ...row, readAt: at });
    return Promise.resolve(true);
  }

  markAllRead(userId: string, upTo: TimePosition | null, at: Date): Promise<number> {
    let marked = 0;
    for (const row of this.#rows.all()) {
      if (row.userId !== userId || row.readAt !== null) continue;
      if (upTo !== null && !(olderThan(row, upTo) || row.id === upTo.id)) continue;
      this.#rows.update({ ...row, readAt: at });
      marked += 1;
    }
    return Promise.resolve(marked);
  }

  deleteForMember(projectId: string, userId: string): Promise<number> {
    return Promise.resolve(
      this.#deleteWhere((row) => row.projectId === projectId && row.userId === userId),
    );
  }

  deleteForUser(userId: string): Promise<number> {
    for (const preference of this.#preferences.all()) {
      if (preference.userId === userId) this.#preferences.delete(preference.id);
    }
    return Promise.resolve(this.#deleteWhere((row) => row.userId === userId));
  }

  purgeBefore(before: Date): Promise<number> {
    return Promise.resolve(this.#deleteWhere((row) => row.createdAt.getTime() < before.getTime()));
  }

  preferences(userId: string): Promise<NotificationPreference[]> {
    return Promise.resolve(
      this.#preferences
        .all()
        .filter((row) => row.userId === userId)
        .map(({ type, inApp, email }) => ({ type, inApp, email })),
    );
  }

  savePreferences(
    userId: string,
    preferences: readonly NotificationPreference[],
    at: Date,
  ): Promise<void> {
    for (const { type, inApp, email } of preferences) {
      const row: StoredPreference = {
        id: preferenceId(userId, type),
        userId,
        type,
        inApp,
        email,
        updatedAt: at,
      };
      if (!this.#preferences.update(row)) this.#preferences.insert(row);
    }
    return Promise.resolve();
  }

  #deleteWhere(matches: (row: Notification) => boolean): number {
    let deleted = 0;
    for (const row of this.#rows.all()) {
      if (matches(row)) {
        this.#rows.delete(row.id);
        deleted += 1;
      }
    }
    return deleted;
  }
}
