export interface RateLimitHit {
  /** Hits recorded for the key in the current window, including this one. */
  readonly count: number;
  /** When the current window ends and the count starts again from zero. */
  readonly resetAt: Date;
}

/**
 * Fixed-window hit counter shared by every rate limit. The memory version serves one process;
 * the Postgres version holds limits across instances that share the database.
 */
export interface RateLimitStore {
  /** Records one hit, atomically, and returns the window's count including it. */
  hit(key: string, windowMs: number, now: Date): Promise<RateLimitHit>;
  /** Deletes windows that ended at or before `now`, and returns how many. */
  purgeExpired(now: Date): Promise<number>;
}
