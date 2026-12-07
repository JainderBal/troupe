import type { MiddlewareHandler } from 'hono';
import type { Clock } from '../../ports/clock.js';
import type { RateLimitStore } from '../../ports/rate-limit.js';
import { agentTokenRefused, type AgentTokenService } from '../../services/agent-tokens.js';
import type { AppEnv } from '../types.js';
import { rateLimit } from './rate-limit.js';

export interface AgentRateLimit {
  readonly store: RateLimitStore;
  readonly clock: Clock;
  /** Calls one token may make in a window. */
  readonly limit: number;
  readonly windowMs: number;
}

/**
 * The door to the MCP endpoint (#26, #27): every call needs an agent token, and then acts as the
 * token's person through their Claude Code (`via: claude_code`), in its one project if it is
 * limited to one. A refusal is a 401 with a Bearer challenge: `agent_token_missing`,
 * `agent_token_invalid`, `agent_token_expired`, `agent_token_revoked` or `account_deleted`.
 *
 * Each token has a rate limit of its own, so one busy agent cannot crowd out its person's others.
 * Put a limit per client address in front: refusing a token costs a lookup.
 */
export function requireAgentToken(
  agentTokens: AgentTokenService,
  limit: AgentRateLimit,
): MiddlewareHandler<AppEnv> {
  const perToken = rateLimit(limit.store, limit.clock, {
    name: 'agent',
    limit: limit.limit,
    windowMs: limit.windowMs,
    key: (c) => {
      const tokenId = c.get('agentTokenId');
      return tokenId === undefined ? null : `token:${tokenId}`;
    },
  });
  return async (c, next) => {
    const result = await agentTokens.authenticate(c.req.header('authorization') ?? null);
    if (!result.ok) throw agentTokenRefused(result.reason);
    c.set('actor', result.actor);
    c.set('userId', result.actor.userId);
    c.set('agentTokenId', result.token.id);
    return perToken(c, next);
  };
}
