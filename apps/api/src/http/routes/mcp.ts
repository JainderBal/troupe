import type { OpenAPIHono } from '@hono/zod-openapi';
import { bodyLimit } from 'hono/body-limit';
import { Forbidden } from '../../domain/errors.js';
import { payloadTooLarge } from '../errors.js';
import { requireAgentToken } from '../middleware/agent-token.js';
import { actorOf } from '../middleware/authentication.js';
import { clientAddress, rateLimit } from '../middleware/rate-limit.js';
import type { AppEnv, HttpDeps } from '../types.js';

/** Where creators point their Claude Code: `claude mcp add --transport http troupe <api>/mcp`. */
export const MCP_PATH = '/mcp';

/**
 * The door to the MCP endpoint (#27), in order:
 *
 * 1. Browsers are refused. No web page has a reason to call it, and the MCP spec asks servers to
 *    check `Origin` against DNS rebinding; Claude Code sends none.
 * 2. The body limit, as on the API.
 * 3. A limit per client address, so forged tokens are cut off before each costs a lookup.
 * 4. The agent token (`requireAgentToken`), with a limit of its own.
 * 5. The endpoint, for that token's person.
 *
 * It is not in the OpenAPI document: it speaks MCP, not REST.
 */
export function registerMcpRoute(app: OpenAPIHono<AppEnv>, deps: HttpDeps): void {
  const { settings } = deps;
  app.use(MCP_PATH, async (c, next) => {
    if (c.req.header('origin') !== undefined) throw browserRefused();
    await next();
  });
  app.use(
    MCP_PATH,
    bodyLimit({
      maxSize: settings.bodyLimitBytes,
      onError: (c) => payloadTooLarge(c, settings.bodyLimitBytes),
    }),
  );
  app.use(
    MCP_PATH,
    rateLimit(deps.rateLimitStore, deps.clock, {
      name: 'mcp',
      limit: settings.rateLimit.limit,
      windowMs: settings.rateLimit.windowMs,
      key: (c) => `ip:${clientAddress(c, settings.trustedProxies)}`,
    }),
  );
  app.use(
    MCP_PATH,
    requireAgentToken(deps.agentTokens, {
      store: deps.rateLimitStore,
      clock: deps.clock,
      ...settings.agentRateLimit,
    }),
  );
  app.all(MCP_PATH, (c) => {
    const tokenId = c.get('agentTokenId');
    if (tokenId === undefined) throw new Error('The MCP endpoint was reached without a token.');
    return deps.mcp.handle(c.req.raw, { actor: actorOf(c), tokenId });
  });
}

function browserRefused(): Forbidden {
  return new Forbidden(
    'browser_not_allowed',
    'The MCP endpoint takes calls from Claude Code and other MCP clients, not from web pages.',
  );
}
