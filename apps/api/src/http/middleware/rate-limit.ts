import type { Context, MiddlewareHandler } from 'hono';
import { RateLimited } from '../../domain/errors.js';
import type { Clock } from '../../ports/clock.js';
import type { RateLimitHit, RateLimitStore } from '../../ports/rate-limit.js';
import type { AppEnv } from '../types.js';

export interface RateLimitRule {
  /** Names the limit in keys and logs, for example `global` or `rsvp`. */
  readonly name: string;
  readonly limit: number;
  readonly windowMs: number;
  /** Who is counted, for example the client address or the user id. `null` skips the limit. */
  readonly key: (c: Context<AppEnv>) => string | null;
}

/**
 * Counts hits per key in fixed windows. Every response carries `RateLimit-Limit`,
 * `RateLimit-Remaining` and `RateLimit-Reset`; once the limit is passed the request fails with
 * `RateLimited`, which the error mapper turns into a 429 with `Retry-After`.
 *
 * When the store fails (the database is unreachable), the request is let through and a warning is
 * logged: a counter outage must not take the whole API down with it.
 */
export function rateLimit(
  store: RateLimitStore,
  clock: Clock,
  rule: RateLimitRule,
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const subject = rule.key(c);
    if (subject === null) return next();

    const now = clock.now();
    let hit: RateLimitHit;
    try {
      hit = await store.hit(`${rule.name}:${subject}`, rule.windowMs, now);
    } catch (error) {
      c.get('logger').warn(
        { limit: rule.name, err: error instanceof Error ? error.message : String(error) },
        'rate limit store failed; request allowed',
      );
      return next();
    }
    const resetSeconds = Math.max(1, Math.ceil((hit.resetAt.getTime() - now.getTime()) / 1000));
    c.header('RateLimit-Limit', String(rule.limit));
    c.header('RateLimit-Remaining', String(Math.max(0, rule.limit - hit.count)));
    c.header('RateLimit-Reset', String(resetSeconds));

    if (hit.count > rule.limit) {
      throw new RateLimited('rate_limited', 'Too many requests. Try again later.', resetSeconds);
    }
    return next();
  };
}

interface NodeBindings {
  incoming?: { socket?: { remoteAddress?: string } };
}

/**
 * The client's address. Behind a trusted proxy the first `X-Forwarded-For` entry is used;
 * otherwise the socket address from the Node server. Falls back to `unknown`.
 */
export function clientAddress(c: Context, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = c.req.header('x-forwarded-for')?.split(',')[0]?.trim();
    if (forwarded) return forwarded;
  }
  const env = c.env as NodeBindings | undefined;
  return env?.incoming?.socket?.remoteAddress ?? 'unknown';
}

/**
 * Who is calling, as a key: `user:<id>` once authentication (#10) has identified the caller,
 * otherwise `ip:<client address>`.
 */
export function callerKey(c: Context<AppEnv>, trustProxy: boolean): string {
  const userId = c.get('userId');
  return userId === undefined ? `ip:${clientAddress(c, trustProxy)}` : `user:${userId}`;
}
