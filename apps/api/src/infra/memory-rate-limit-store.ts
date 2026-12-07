import type { RateLimitHit, RateLimitStore } from '../ports/rate-limit.js';

/** Ended windows are swept every this many hits, so memory stays bounded without a timer. */
const PURGE_EVERY = 1_000;

/** Single-process fixed-window counter. Good for development and tests, not for several instances. */
export class MemoryRateLimitStore implements RateLimitStore {
  private readonly windows = new Map<string, { count: number; resetAtMs: number }>();
  private hits = 0;

  hit(key: string, windowMs: number, now: Date): Promise<RateLimitHit> {
    const nowMs = now.getTime();
    const windowStart = Math.floor(nowMs / windowMs) * windowMs;
    const resetAtMs = windowStart + windowMs;
    const windowKey = JSON.stringify([key, windowStart]);

    const entry = this.windows.get(windowKey) ?? { count: 0, resetAtMs };
    entry.count += 1;
    this.windows.set(windowKey, entry);

    this.hits += 1;
    if (this.hits % PURGE_EVERY === 0) this.#purge(nowMs);

    return Promise.resolve({ count: entry.count, resetAt: new Date(resetAtMs) });
  }

  purgeExpired(now: Date): Promise<number> {
    return Promise.resolve(this.#purge(now.getTime()));
  }

  get size(): number {
    return this.windows.size;
  }

  #purge(nowMs: number): number {
    let purged = 0;
    for (const [windowKey, entry] of this.windows) {
      if (entry.resetAtMs <= nowMs) {
        this.windows.delete(windowKey);
        purged += 1;
      }
    }
    return purged;
  }
}
