import { describe, expect, it } from 'vitest';
import { MemoryIdempotencyStore } from '../infra/memory-idempotency-store.js';
import { MemoryRateLimitStore } from '../infra/memory-rate-limit-store.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { MaintenanceService } from './maintenance.js';

describe('MaintenanceService.purgeExpired', () => {
  it('deletes expired keys and ended windows, keeps the rest, and logs the counts', async () => {
    const clock = new FixedClock('2026-02-01T10:00:00.000Z');
    const idempotencyStore = new MemoryIdempotencyStore();
    const rateLimitStore = new MemoryRateLimitStore();
    const logger = new MemoryLogger();
    const service = new MaintenanceService({ clock, idempotencyStore, rateLimitStore, logger });

    const claim = (key: string, expiresAt: string) =>
      idempotencyStore.claim({
        scope: 'user:u1',
        key,
        claimId: `claim-${key}`,
        fingerprint: 'f',
        now: clock.now(),
        lockedUntil: new Date('2026-02-01T10:01:00.000Z'),
        expiresAt: new Date(expiresAt),
      });
    await claim('old', '2026-02-01T10:30:00.000Z');
    await claim('fresh', '2026-02-02T10:00:00.000Z');
    await rateLimitStore.hit('ip:203.0.113.1', 60_000, clock.now());
    await rateLimitStore.hit('ip:203.0.113.2', 60_000, new Date('2026-02-01T11:00:00.000Z'));

    clock.set('2026-02-01T11:00:30.000Z');
    expect(await service.purgeExpired()).toEqual({ idempotencyKeys: 1, rateLimitWindows: 1 });
    expect(rateLimitStore.size).toBe(1);
    expect(logger.find('expired request-safety rows purged')?.fields).toEqual({
      idempotencyKeys: 1,
      rateLimitWindows: 1,
    });
    expect(await service.purgeExpired()).toEqual({ idempotencyKeys: 0, rateLimitWindows: 0 });
  });
});
