import type { MiddlewareHandler } from 'hono';
import type { Clock } from '../../ports/clock.js';
import type { IdGenerator } from '../../ports/ids.js';
import type { Logger } from '../../ports/logger.js';
import type { Telemetry } from '../../ports/telemetry.js';
import type { AppEnv, HttpSettings } from '../types.js';
import { clientAddress } from './rate-limit.js';

const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{8,128}$/;

/**
 * A path on a project page's link: the page itself (#92), or applying through it (#93). The part
 * after `pages/` is the page's token.
 */
const PAGE_PATH = /^(\/api\/v1\/(?:public\/)?pages\/)[^/]*/;

/**
 * The path as the access log shows it: a project page's token (#92) becomes `:token`, on the page
 * and on the routes that apply through it (#93), as Troupe never logs one (ADR 0025).
 */
export function loggedPath(path: string): string {
  return path.replace(PAGE_PATH, '$1:token');
}

/**
 * Gives every request an id (a well-formed incoming `X-Request-Id` is kept, anything else is
 * replaced), a child logger carrying it, and one access log line when the response is ready, with
 * the signed-in user's id when there is one, and the agent token's for a call from Claude Code.
 *
 * Only the path is logged, never the query string: some routes carry single-use tickets there.
 * A project page's token in the path, on the page or on applying through it, is logged as
 * `:token`.
 * At debug level a second line shows `X-Forwarded-For` and the client address taken from it, to
 * count the proxies in front of the API (`TRUST_PROXY`) on a new host. While traces are on, the
 * line carries the request's trace id, to find its trace from its log (#59).
 */
export function requestContext(deps: {
  ids: IdGenerator;
  logger: Logger;
  clock: Clock;
  settings: Pick<HttpSettings, 'trustedProxies'>;
  telemetry?: Telemetry;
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
    const traceId = deps.telemetry?.traceId() ?? null;
    logger.info(
      {
        method: c.req.method,
        path: loggedPath(c.req.path),
        status: c.res.status,
        durationMs: deps.clock.now().getTime() - started,
        ...(userId === undefined ? {} : { userId }),
        ...(tokenId === undefined ? {} : { tokenId }),
        ...(traceId === null ? {} : { traceId }),
      },
      'request',
    );
    logger.debug(
      {
        forwardedFor: c.req.header('x-forwarded-for') ?? null,
        clientAddress: clientAddress(c, deps.settings.trustedProxies),
      },
      'client address',
    );
  };
}
