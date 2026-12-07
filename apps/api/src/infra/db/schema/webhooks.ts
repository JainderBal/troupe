import { index, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core';

/** One row per webhook delivery handled, written with the changes it caused (#11). */
export const processedWebhooks = pgTable(
  'processed_webhooks',
  {
    provider: text().notNull(),
    deliveryId: text().notNull(),
    processedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.provider, table.deliveryId] }),
    index('processed_webhooks_processed_at_idx').on(table.processedAt),
  ],
);
