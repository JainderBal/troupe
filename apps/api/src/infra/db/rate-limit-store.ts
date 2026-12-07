import { lte, sql } from 'drizzle-orm';
import type { RateLimitHit, RateLimitStore } from '../../ports/rate-limit.js';
import type { Database } from './database.js';
import { rateLimitCounters } from './schema/request-safety.js';

/**
 * Fixed-window counters in Postgres, so a limit holds across every instance. Each hit is one
 * upsert: the row lock on the window serializes concurrent hits, and the returned count is exact.
 */
export class PostgresRateLimitStore implements RateLimitStore {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async hit(key: string, windowMs: number, now: Date): Promise<RateLimitHit> {
    const windowStart = new Date(Math.floor(now.getTime() / windowMs) * windowMs);
    const resetAt = new Date(windowStart.getTime() + windowMs);
    const [row] = await this.#db
      .insert(rateLimitCounters)
      .values({ key, windowStart, count: 1, expiresAt: resetAt })
      .onConflictDoUpdate({
        target: [rateLimitCounters.key, rateLimitCounters.windowStart],
        set: { count: sql`${rateLimitCounters.count} + 1` },
      })
      .returning({ count: rateLimitCounters.count });
    if (!row) throw new Error('The rate-limit upsert returned no row.');
    return { count: row.count, resetAt };
  }

  async purgeExpired(now: Date): Promise<number> {
    const purged = await this.#db
      .delete(rateLimitCounters)
      .where(lte(rateLimitCounters.expiresAt, now));
    return purged.rowCount ?? 0;
  }
}
