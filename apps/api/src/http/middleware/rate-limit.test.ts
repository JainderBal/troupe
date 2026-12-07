import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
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
