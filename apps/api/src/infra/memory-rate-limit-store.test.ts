import { describe, expect, it } from 'vitest';
import { MemoryRateLimitStore } from './memory-rate-limit-store.js';

describe('MemoryRateLimitStore', () => {
  it('counts hits per key within a fixed window', async () => {
    const store = new MemoryRateLimitStore();
    const now = new Date('2026-01-01T00:00:30.000Z');
    expect(await store.hit('a', 60_000, now)).toEqual({
      count: 1,
      resetAt: new Date('2026-01-01T00:01:00.000Z'),
    });
    expect((await store.hit('a', 60_000, now)).count).toBe(2);
    expect((await store.hit('b', 60_000, now)).count).toBe(1);
  });

  it('starts again in the next window', async () => {
    const store = new MemoryRateLimitStore();
    await store.hit('a', 60_000, new Date('2026-01-01T00:00:59.999Z'));
    const next = await store.hit('a', 60_000, new Date('2026-01-01T00:01:00.000Z'));
    expect(next.count).toBe(1);
  });

  it('prunes ended windows', async () => {
    const store = new MemoryRateLimitStore();
    await store.hit('a', 1_000, new Date(0));
    await store.hit('b', 1_000, new Date(5_000));
    store.prune(5_500);
    expect(store.size).toBe(1);
    for (let i = 0; i < 1_000; i += 1) await store.hit(`k${i}`, 1_000, new Date(10_000));
    expect(store.size).toBeLessThanOrEqual(1_000);
  });
});
