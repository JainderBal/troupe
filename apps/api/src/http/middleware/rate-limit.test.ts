import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import type { RateLimitHit, RateLimitStore } from '../../ports/rate-limit.js';
import { createTestApp } from '../../testing/http.js';
import type { AppEnv } from '../types.js';
import { callerKey } from './rate-limit.js';

async function keyOf(init: { userId?: string; forwardedFor?: string; trustProxy: boolean }) {
  const app = new Hono<AppEnv>()
    .use(async (c, next) => {
      if (init.userId !== undefined) c.set('userId', init.userId);
      await next();
    })
    .get('/', (c) => c.text(callerKey(c, init.trustProxy)));
  const headers: Record<string, string> =
    init.forwardedFor === undefined ? {} : { 'X-Forwarded-For': init.forwardedFor };
  const response = await app.request('/', { headers });
  return response.text();
}

describe('callerKey', () => {
  it('names the signed-in user', async () => {
    expect(await keyOf({ userId: 'u_123', forwardedFor: '203.0.113.9', trustProxy: true })).toBe(
      'user:u_123',
    );
  });

  it('falls back to the client address, trusting X-Forwarded-For only behind a proxy', async () => {
    expect(await keyOf({ forwardedFor: '203.0.113.9, 10.0.0.1', trustProxy: true })).toBe(
      'ip:203.0.113.9',
    );
    expect(await keyOf({ forwardedFor: '203.0.113.9', trustProxy: false })).toBe('ip:unknown');
  });
});

/** A counter whose database is gone. */
class UnreachableStore implements RateLimitStore {
  hit(): Promise<RateLimitHit> {
    return Promise.reject(new Error('connect ECONNREFUSED 10.0.0.5:5432'));
  }

  purgeExpired(): Promise<number> {
    return Promise.resolve(0);
  }
}

describe('rateLimit', () => {
  it('counts each client and refuses the hit past the limit with 429', async () => {
    const { app } = createTestApp({ settings: { rateLimit: { limit: 2, windowMs: 60_000 } } });
    const call = (address: string) =>
      app.request('/api/v1/meta', { headers: { 'X-Forwarded-For': address } });

    expect((await call('203.0.113.1')).headers.get('ratelimit-remaining')).toBe('1');
    expect((await call('203.0.113.1')).headers.get('ratelimit-remaining')).toBe('0');
    const refused = await call('203.0.113.1');
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe('60');
    expect((await call('203.0.113.2')).status).toBe(200);
  });

  it('lets requests through, and warns, when the store fails', async () => {
    const { app, logger } = createTestApp({ rateLimitStore: new UnreachableStore() });
    const response = await app.request('/api/v1/meta');
    expect(response.status).toBe(200);
    expect(response.headers.get('ratelimit-limit')).toBeNull();
    expect(logger.find('rate limit store failed; request allowed')).toMatchObject({
      level: 'warn',
      fields: { limit: 'global', err: 'connect ECONNREFUSED 10.0.0.5:5432' },
    });
  });
});
