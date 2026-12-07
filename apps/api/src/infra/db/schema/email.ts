import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { EmailSource, EmailStatus, SuppressionReason } from '../../../domain/email.js';

/**
 * Emails (#9): one row per email, inserted with the job that sends it. The address and content
 * are cleared once a real provider has taken the email; `recipient_hash` stays for the throttle.
 */
export const emails = pgTable(
  'emails',
  {
    id: uuid().primaryKey(),
    template: text().notNull(),
    source: text().$type<EmailSource>().notNull(),
    recipientHash: text().notNull(),
    // `to` is a reserved word in SQL.
    toAddress: text(),
    subject: text(),
    textBody: text(),
    htmlBody: text(),
    status: text().$type<EmailStatus>().notNull(),
    provider: text(),
    providerMessageId: text(),
    error: text(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    finishedAt: timestamp({ withTimezone: true }),
  },
  (table) => [
    index('emails_recipient_idx').on(table.recipientHash, table.source, table.createdAt),
    index('emails_created_at_idx').on(table.createdAt),
    check('emails_source_check', sql`${table.source} in ('app', 'public_form')`),
    check('emails_status_check', sql`${table.status} in ('queued', 'sent', 'skipped', 'failed')`),
  ],
);

/** Addresses (by hash) that get no more email. Kept until removed. */
export const emailSuppressions = pgTable(
  'email_suppressions',
  {
    recipientHash: text().primaryKey(),
    reason: text().$type<SuppressionReason>().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    check(
      'email_suppressions_reason_check',
      sql`${table.reason} in ('unsubscribed', 'bounced', 'complained')`,
    ),
  ],
);
