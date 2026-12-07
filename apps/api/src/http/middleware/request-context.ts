import type { MiddlewareHandler } from 'hono';
import type { Clock } from '../../ports/clock.js';
import type { IdGenerator } from '../../ports/ids.js';
import type { Logger } from '../../ports/logger.js';
import type { AppEnv } from '../types.js';

const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{8,128}$/;

/**
 * Gives every request an id (a well-formed incoming `X-Request-Id` is kept, anything else is
 * replaced), a child logger carrying it, and one access log line when the response is ready, with
 * the signed-in user's id when there is one, and the agent token's for a call from Claude Code.
 *
 * Only the path is logged, never the query string: some routes carry single-use tickets there.
 */
export function requestContext(deps: {
  ids: IdGenerator;
  logger: Logger;
  clock: Clock;
}): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const incoming = c.req.header('x-request-id');
    const requestId = incoming && SAFE_REQUEST_ID.test(incoming) ? incoming : deps.ids.next();
    const logger = deps.logger.child({ requestId });
    c.set('requestId', requestId);
    c.set('logger', logger);
    c.header('X-Request-Id', requestId);

    const started = deps.clock.now().getTime();
    await next();
    const userId = c.get('userId');
    const tokenId = c.get('agentTokenId');
    logger.info(
      {
        method: c.req.method,
        path: c.req.path,
        status: c.res.status,
        durationMs: deps.clock.now().getTime() - started,
        ...(userId === undefined ? {} : { userId }),
        ...(tokenId === undefined ? {} : { tokenId }),
      },
      'request',
    );
  };
}
