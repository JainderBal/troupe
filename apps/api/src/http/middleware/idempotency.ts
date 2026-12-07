import { createHash } from 'node:crypto';
import type { Context, MiddlewareHandler } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { Conflict, Validation } from '../../domain/errors.js';
import type { Clock } from '../../ports/clock.js';
import type { IdGenerator } from '../../ports/ids.js';
import type {
  IdempotencyClaimRef,
  IdempotencyStore,
  StoredResponse,
} from '../../ports/idempotency.js';
import { invalidRequest } from '../errors.js';
import type { AppEnv } from '../types.js';

/** Visible ASCII only. Clients send a fresh UUID with every new request. */
const KEY_SHAPE = /^[\x21-\x7e]{1,255}$/;
const REPLAYED_HEADERS = ['content-type', 'location', 'etag'] as const;

export const IDEMPOTENCY_KEY_HEADER = 'Idempotency-Key';
export const REPLAYED_HEADER = 'Idempotent-Replayed';

export interface IdempotencyRule {
  /** How long a completed response is replayed, and the key refused for other requests. */
  readonly ttlMs: number;
  /** How long a running request blocks duplicates before it counts as abandoned. */
  readonly leaseMs: number;
  /** Whose key it is: the signed-in user, or else the client address. */
  readonly scope: (c: Context<AppEnv>) => string;
}

/**
 * `Idempotency-Key` on POST requests, so a double-clicked submit or a retried network call
 * creates one record. The key is claimed before the route runs:
 *
 * - claimed: the route runs. A 2xx response is stored and replayed to every retry until the key
 *   expires, with `Idempotent-Replayed: true`. Any other response releases the key: nothing was
 *   committed, so a retry runs again.
 * - same key, different method, path, query or body: 422 `idempotency_key_reused`.
 * - same request still running: 409 `idempotency_key_in_use` with `Retry-After: 1`.
 *
 * Requests without the header are untouched.
 */
export function idempotency(
  store: IdempotencyStore,
  clock: Clock,
  ids: IdGenerator,
  rule: IdempotencyRule,
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const key = c.req.header(IDEMPOTENCY_KEY_HEADER);
    if (c.req.method !== 'POST' || key === undefined) return next();
    if (!KEY_SHAPE.test(key)) {
      return invalidRequest(c, [
        {
          path: 'header.idempotency-key',
          message: 'Use 1 to 255 visible ASCII characters, such as a UUID.',
          code: 'invalid_format',
        },
      ]);
    }

    const claim: IdempotencyClaimRef = { scope: rule.scope(c), key, claimId: ids.next() };
    const now = clock.now().getTime();
    const result = await store.claim({
      ...claim,
      fingerprint: await fingerprintOf(c),
      now: new Date(now),
      lockedUntil: new Date(now + rule.leaseMs),
      expiresAt: new Date(now + rule.ttlMs),
    });

    switch (result.outcome) {
      case 'mismatch':
        throw new Validation(
          'idempotency_key_reused',
          'This Idempotency-Key was already used for a different request. Send a new key with every new request.',
        );
      case 'in_progress':
        c.header('Retry-After', '1');
        throw new Conflict(
          'idempotency_key_in_use',
          'A request with this Idempotency-Key is still running. Retry in a moment.',
        );
      case 'completed':
        c.get('logger').debug({ status: result.response.status }, 'idempotent replay');
        return replay(c, result.response);
      case 'claimed':
        break;
    }

    try {
      await next();
    } catch (error) {
      // Hono turns errors into responses before they reach here; anything else is a crash.
      await settle(c, store, claim, null);
      throw error;
    }
    await settle(c, store, claim, c.res);
  };
}

/** SHA-256 of the method, path, query and body bytes. */
async function fingerprintOf(c: Context): Promise<string> {
  const { pathname, search } = new URL(c.req.url);
  const body = await c.req.arrayBuffer();
  return createHash('sha256')
    .update(`${c.req.method} ${pathname}${search}\n`)
    .update(new Uint8Array(body))
    .digest('base64url');
}

function replay(c: Context<AppEnv>, response: StoredResponse): Response {
  const headers = { ...response.headers, [REPLAYED_HEADER]: 'true' };
  if (response.status === 204) return c.body(null, 204, headers);
  return c.body(response.body, response.status as ContentfulStatusCode, headers);
}

/**
 * Stores a 2xx response for replay, and releases the key for anything else. A store failure is
 * logged and never changes the response: the request already ran. The key then stays claimed
 * until its lease ends, and only then may a retry run again.
 */
async function settle(
  c: Context<AppEnv>,
  store: IdempotencyStore,
  claim: IdempotencyClaimRef,
  response: Response | null,
): Promise<void> {
  const logger = c.get('logger');
  try {
    if (response && response.status >= 200 && response.status < 300) {
      if (!(await store.complete(claim, await snapshot(response)))) {
        logger.warn({}, 'idempotency key was taken over before the response was stored');
      }
    } else {
      await store.release(claim);
    }
  } catch (error) {
    logger.error(
      { err: error instanceof Error ? error.message : String(error) },
      'idempotency key could not be settled',
    );
  }
}

async function snapshot(response: Response): Promise<StoredResponse> {
  const headers: Record<string, string> = {};
  for (const name of REPLAYED_HEADERS) {
    const value = response.headers.get(name);
    if (value !== null) headers[name] = value;
  }
  return { status: response.status, headers, body: await response.clone().text() };
}
