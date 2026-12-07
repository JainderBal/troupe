import { describe, expect, it } from 'vitest';
import { MemoryRateLimitStore } from './memory-rate-limit-store.js';

describe('MemoryRateLimitStore', () => {
  it('sweeps ended windows every thousand hits, so memory stays bounded', async () => {
    const store = new MemoryRateLimitStore();
    await store.hit('a', 1_000, new Date(0));
    for (let i = 0; i < 999; i += 1) await store.hit(`k${i}`, 1_000, new Date(10_000));
    expect(store.size).toBe(999);
  });
});
