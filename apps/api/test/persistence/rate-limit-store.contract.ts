import { beforeEach, describe, expect, it } from 'vitest';
import type { RateLimitStore } from '../../src/ports/rate-limit.js';

const MINUTE = 60_000;

/**
 * The contract every RateLimitStore version passes. `create` returns a fresh, empty store for
 * each test.
 */
export function rateLimitStoreContract(name: string, create: () => Promise<RateLimitStore>): void {
  describe(`RateLimitStore contract (${name})`, () => {
    let store: RateLimitStore;
    beforeEach(async () => {
      store = await create();
    });

    it('counts hits per key in fixed windows', async () => {
      const now = new Date('2026-02-01T10:00:30.000Z');
      expect(await store.hit('global:ip:a', MINUTE, now)).toEqual({
        count: 1,
        resetAt: new Date('2026-02-01T10:01:00.000Z'),
      });
      expect((await store.hit('global:ip:a', MINUTE, now)).count).toBe(2);
      expect((await store.hit('global:ip:b', MINUTE, now)).count).toBe(1);
      expect((await store.hit('rsvp:ip:a', MINUTE, now)).count).toBe(1);
    });

    it('starts again in the next window', async () => {
      await store.hit('global:ip:a', MINUTE, new Date('2026-02-01T10:00:59.999Z'));
      const next = await store.hit('global:ip:a', MINUTE, new Date('2026-02-01T10:01:00.000Z'));
      expect(next).toEqual({ count: 1, resetAt: new Date('2026-02-01T10:02:00.000Z') });
    });

    it('counts concurrent hits exactly', async () => {
      const now = new Date('2026-02-01T10:00:00.000Z');
      const hits = await Promise.all(
        Array.from({ length: 25 }, () => store.hit('global:ip:a', MINUTE, now)),
      );
      expect(hits.map((hit) => hit.count).sort((a, b) => a - b)).toEqual(
        Array.from({ length: 25 }, (_, index) => index + 1),
      );
    });

    it('purges windows that have ended, and only those', async () => {
      await store.hit('global:ip:a', MINUTE, new Date('2026-02-01T10:00:00.000Z'));
      await store.hit('global:ip:b', MINUTE, new Date('2026-02-01T10:00:10.000Z'));
      await store.hit('global:ip:a', MINUTE, new Date('2026-02-01T10:01:00.000Z'));

      expect(await store.purgeExpired(new Date('2026-02-01T10:01:00.000Z'))).toBe(2);
      expect(await store.purgeExpired(new Date('2026-02-01T10:01:00.000Z'))).toBe(0);
      const current = await store.hit('global:ip:a', MINUTE, new Date('2026-02-01T10:01:30.000Z'));
      expect(current.count).toBe(2);
    });
  });
}
