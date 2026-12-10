import type { MiddlewareHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { AppEnv } from '../types.js';
import { REALTIME_STREAM } from './authentication.js';

/**
 * Requests that stay open by design (#57): a realtime stream (#23) holds its connection for as
 * long as the page is open, and an upload to the local storage driver's URL (#24) takes as long
 * as the file does to arrive.
 */
export function staysOpen(method: string, path: string): boolean {
  return REALTIME_STREAM.test(path) || (method === 'PUT' && path.startsWith('/api/v1/uploads/'));
}

export const REQUEST_TIMEOUT_DETAIL =
  'The request took too long. Try it again: a write sent with an Idempotency-Key is replayed, ' +
  'never done twice.';

/**
 * Answers a request still running after `timeoutMs` with a 504 `request_timeout` (#57), so a
 * stuck dependency holds no connection for ever. The work itself goes on: a write still commits,
 * and its Idempotency-Key replays the outcome to the retry.
 */
export function requestTimeout(timeoutMs: number): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        c.get('logger').warn({ timeoutMs }, 'request timed out');
        reject(new HTTPException(504, { message: REQUEST_TIMEOUT_DETAIL }));
      }, timeoutMs);
    });
    try {
      await Promise.race([next(), expired]);
    } finally {
      clearTimeout(timer);
    }
  };
}
