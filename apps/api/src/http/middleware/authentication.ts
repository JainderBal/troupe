import type { Context, MiddlewareHandler } from 'hono';
import type { Actor } from '../../domain/users.js';
import { type IdentityService, signInRequired } from '../../services/identity.js';
import type { AppEnv } from '../types.js';

/**
 * Realtime streams (#23): `EventSource` cannot send a session token, so they carry a single-use
 * ticket in the URL, which the stream checks itself.
 */
export const REALTIME_STREAM = /^\/api\/v1\/realtime\/(?:me|projects\/[^/]+)\/stream$/;

/**
 * The local storage driver's signed URLs (#24): a browser sends a file to one, or opens one to
 * download, without a session; the URL's own token says what it allows.
 */
const LOCAL_FILES = /^\/api\/v1\/(?:uploads|downloads)\/[^/]+$/;

/** Paths under `/api/v1` anyone may call. Every other path there needs a signed-in user. */
export function isPublicApiPath(path: string): boolean {
  return (
    path === '/api/v1/meta' ||
    path.startsWith('/api/v1/public/') ||
    REALTIME_STREAM.test(path) ||
    LOCAL_FILES.test(path)
  );
}

/**
 * Identifies the caller from the request's credentials and stores the actor in the context. It
 * never refuses a request itself: public routes work signed out, and `requireSignIn` refuses the
 * rest. If the provider cannot be asked, the error is kept for `requireSignIn` to throw.
 */
export function authenticate(identity: IdentityService): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (c.req.method !== 'OPTIONS') {
      try {
        const result = await identity.authenticate(c.req.raw.headers);
        if (result.ok) {
          c.set('actor', result.actor);
          c.set('userId', result.actor.userId);
        } else {
          c.set('signInRefusal', result.reason);
        }
      } catch (error) {
        c.set('authenticationError', error instanceof Error ? error : new Error(String(error)));
      }
    }
    await next();
  };
}

/**
 * Deny by default: every request under `/api/v1` needs a signed-in user unless its path is public
 * (`isPublicApiPath`), including paths no route matches, so a 404 never tells a stranger what
 * exists.
 */
export function requireSignIn(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (c.req.method !== 'OPTIONS' && !isPublicApiPath(c.req.path)) actorOf(c);
    await next();
  };
}

/**
 * The signed-in actor.
 *
 * @throws the provider's error when it could not be asked, else Unauthenticated.
 */
export function actorOf(c: Context<AppEnv>): Actor {
  const actor = c.get('actor');
  if (actor !== undefined) return actor;
  const error = c.get('authenticationError');
  if (error !== undefined) throw error;
  throw signInRequired(c.get('signInRefusal') ?? 'missing');
}
