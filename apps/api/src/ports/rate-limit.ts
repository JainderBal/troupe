export interface RateLimitHit {
  /** Hits recorded for the key in the current window, including this one. */
  readonly count: number;
  /** When the current window ends and the count starts again from zero. */
  readonly resetAt: Date;
}

/**
 * Fixed-window hit counter shared by every rate limit. The memory version serves one process;
 * the Postgres version (#6) holds limits across instances.
 */
export interface RateLimitStore {
  hit(key: string, windowMs: number, now: Date): Promise<RateLimitHit>;
}
