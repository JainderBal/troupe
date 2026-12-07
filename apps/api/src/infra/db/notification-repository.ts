import { and, desc, eq, isNull, lt, type SQL, sql } from 'drizzle-orm';
import type { Notification, NotificationPreference } from '../../domain/notifications.js';
import type { TimePosition } from '../../domain/pagination.js';
import type { InboxQuery, NotificationRepository } from '../../repositories/notifications.js';
import { notificationPreferences, notifications } from './schema/notifications.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

type NotificationRow = typeof notifications.$inferSelect;

function toNotification(row: NotificationRow): Notification {
  // The consumer wrote `data` for its type, so the pair is one of the union's.
  return {
    id: row.id,
    userId: row.userId,
    eventId: row.eventId,
    type: row.type,
    projectId: row.projectId,
    actorId: row.actorId,
    via: row.via,
    data: row.data,
    createdAt: row.createdAt,
    readAt: row.readAt,
  } as Notification;
}

/** Notifications up to `position` (it included), in the inbox's order. */
function upTo(position: TimePosition): SQL {
  return sql`(${notifications.createdAt}, ${notifications.id}) <= (${position.createdAt.toISOString()}::timestamptz, ${position.id}::uuid)`;
}

export class PostgresNotificationRepository implements NotificationRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insert(notification: Notification): Promise<boolean> {
    const inserted = await this.#uow
      .executor()
      .insert(notifications)
      .values(notification)
      .onConflictDoNothing({ target: [notifications.userId, notifications.eventId] })
      .returning({ id: notifications.id });
    return inserted.length === 1;
  }

  async get(userId: string, id: string): Promise<Notification | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(notifications)
      .where(and(eq(notifications.id, id), eq(notifications.userId, userId)));
    return row === undefined ? null : toNotification(row);
  }

  async list(userId: string, query: InboxQuery): Promise<Notification[]> {
    const { unreadOnly, before, limit } = query;
    const conditions: SQL[] = [eq(notifications.userId, userId)];
    if (unreadOnly) conditions.push(isNull(notifications.readAt));
    if (before !== null) {
      conditions.push(
        sql`(${notifications.createdAt}, ${notifications.id}) < (${before.createdAt.toISOString()}::timestamptz, ${before.id}::uuid)`,
      );
    }
    const rows = await this.#uow
      .executor()
      .select()
      .from(notifications)
      .where(and(...conditions))
      .orderBy(desc(notifications.createdAt), desc(notifications.id))
      .limit(limit + 1);
    return rows.map(toNotification);
  }

  async countUnread(userId: string): Promise<number> {
    const [row] = await this.#uow
      .executor()
      .select({ count: sql<number>`count(*)::int` })
      .from(notifications)
      .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
    return row?.count ?? 0;
  }

  async markRead(userId: string, id: string, at: Date): Promise<boolean> {
    // Read already, it keeps the time it was first read; the row is still found.
    const [row] = await this.#uow
      .executor()
      .update(notifications)
      .set({ readAt: sql`coalesce(${notifications.readAt}, ${at.toISOString()}::timestamptz)` })
      .where(and(eq(notifications.id, id), eq(notifications.userId, userId)))
      .returning({ id: notifications.id });
    return row !== undefined;
  }

  async markAllRead(userId: string, position: TimePosition | null, at: Date): Promise<number> {
    const conditions: SQL[] = [eq(notifications.userId, userId), isNull(notifications.readAt)];
    if (position !== null) conditions.push(upTo(position));
    const marked = await this.#uow
      .executor()
      .update(notifications)
      .set({ readAt: at })
      .where(and(...conditions));
    return marked.rowCount ?? 0;
  }

  async deleteForMember(projectId: string, userId: string): Promise<number> {
    const deleted = await this.#uow
      .executor()
      .delete(notifications)
      .where(and(eq(notifications.projectId, projectId), eq(notifications.userId, userId)));
    return deleted.rowCount ?? 0;
  }

  async deleteForUser(userId: string): Promise<number> {
    const executor = this.#uow.executor();
    await executor
      .delete(notificationPreferences)
      .where(eq(notificationPreferences.userId, userId));
    const deleted = await executor.delete(notifications).where(eq(notifications.userId, userId));
    return deleted.rowCount ?? 0;
  }

  async purgeBefore(before: Date): Promise<number> {
    const purged = await this.#uow
      .executor()
      .delete(notifications)
      .where(lt(notifications.createdAt, before));
    return purged.rowCount ?? 0;
  }

  async preferences(userId: string): Promise<NotificationPreference[]> {
    return this.#uow
      .executor()
      .select({
        type: notificationPreferences.type,
        inApp: notificationPreferences.inApp,
        email: notificationPreferences.email,
      })
      .from(notificationPreferences)
      .where(eq(notificationPreferences.userId, userId));
  }

  async savePreferences(
    userId: string,
    preferences: readonly NotificationPreference[],
    at: Date,
  ): Promise<void> {
    if (preferences.length === 0) return;
    await this.#uow
      .executor()
      .insert(notificationPreferences)
      .values(
        preferences.map(({ type, inApp, email }) => ({
          userId,
          type,
          inApp,
          email,
          updatedAt: at,
        })),
      )
      .onConflictDoUpdate({
        target: [notificationPreferences.userId, notificationPreferences.type],
        set: {
          inApp: sql`excluded.in_app`,
          email: sql`excluded.email`,
          updatedAt: sql`excluded.updated_at`,
        },
      });
  }
}
