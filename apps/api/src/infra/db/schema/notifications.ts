import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { EventChannel } from '../../../domain/events.js';
import type { NotificationContent, NotificationType } from '../../../domain/notifications.js';
import { projects } from './projects.js';
import { users } from './users.js';

/**
 * Notifications (#25): one row per person per event, written by the notification consumer. The
 * unique (user, event) index is what makes a redelivered event notify nobody twice. A project's
 * notifications go with it; a person's go when they leave it, or delete their account.
 *
 * `data` holds the ids and small facts of its type (`NotificationDataByType`), never a message's
 * words: names and titles are read when the notification is shown.
 */
export const notifications = pgTable(
  'notifications',
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    eventId: uuid().notNull(),
    type: text().$type<NotificationType>().notNull(),
    projectId: uuid().references(() => projects.id, { onDelete: 'cascade' }),
    actorId: uuid()
      .notNull()
      .references(() => users.id),
    via: text().$type<EventChannel>().notNull(),
    data: jsonb().$type<NotificationContent['data']>().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    readAt: timestamp({ withTimezone: true }),
  },
  (table) => [
    uniqueIndex('notifications_event_idx').on(table.userId, table.eventId),
    // Ascending, read backwards for newest first (§23's Paging).
    index('notifications_inbox_idx').on(table.userId, table.createdAt, table.id),
    // What the unread count and the unread list read: small, as people read what they get.
    index('notifications_unread_idx')
      .on(table.userId, table.createdAt, table.id)
      .where(sql`${table.readAt} is null`),
    index('notifications_project_idx').on(table.projectId, table.userId),
    index('notifications_created_idx').on(table.createdAt),
    check(
      'notifications_type_check',
      sql`${table.type} in ('invitation_received', 'invitation_suggested', 'mentioned', 'task_assigned', 'terms_waiting', 'application_received', 'application_declined', 'application_accepted', 'release_day', 'submission_approved', 'changes_requested', 'reconciliation_mismatch', 'payout_account_needed', 'campaign_ended', 'cancel_requested', 'project_cancelled', 'ship_by_warning', 'contribution_requested', 'contribution_reminder', 'cost_release_held', 'cost_receipt_overdue', 'payout_proposed', 'payout_held', 'settle_up_due')`,
    ),
    check('notifications_via_check', sql`${table.via} in ('web', 'claude_code', 'system')`),
    check('notifications_data_check', sql`jsonb_typeof(${table.data}) = 'object'`),
  ],
);

/**
 * Each person's choice per notification type (#25): whether it shows in the app, and whether it
 * is emailed. A type without a row has the default: both on.
 */
export const notificationPreferences = pgTable(
  'notification_prefs',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: text().$type<NotificationType>().notNull(),
    inApp: boolean().notNull(),
    email: boolean().notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.type] }),
    check(
      'notification_prefs_type_check',
      sql`${table.type} in ('invitation_received', 'invitation_suggested', 'mentioned', 'task_assigned', 'terms_waiting', 'application_received', 'application_declined', 'application_accepted', 'release_day', 'submission_approved', 'changes_requested', 'reconciliation_mismatch', 'payout_account_needed', 'campaign_ended', 'cancel_requested', 'project_cancelled', 'ship_by_warning', 'contribution_requested', 'contribution_reminder', 'cost_release_held', 'cost_receipt_overdue', 'payout_proposed', 'payout_held', 'settle_up_due')`,
    ),
  ],
);
