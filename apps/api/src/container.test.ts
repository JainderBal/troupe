import { describe, expect, it } from 'vitest';
import { createContainer, httpSettings } from './container.js';
import { testConfig } from './testing/config.js';
import { FixedClock } from './testing/fixed-clock.js';
import { MemoryLogger } from './testing/memory-logger.js';
import { SequentialIds } from './testing/sequential-ids.js';

describe('createContainer', () => {
  it('wires the system clock, UUIDv7 ids and the pino logger by default', () => {
    const container = createContainer(testConfig());
    expect(Math.abs(container.clock.now().getTime() - Date.now())).toBeLessThan(1000);
    expect(container.ids.next()).toMatch(/^[0-9a-f-]{36}$/);
    expect(typeof container.logger.child({}).info).toBe('function');
  });

  it('accepts test doubles', () => {
    const clock = new FixedClock('2026-03-01T09:00:00.000Z');
    const container = createContainer(testConfig(), { clock, ids: new SequentialIds() });
    expect(container.clock.now().toISOString()).toBe('2026-03-01T09:00:00.000Z');
    clock.advance({ days: 1, hours: 2, minutes: 3, seconds: 4, ms: 5 });
    expect(container.clock.now().toISOString()).toBe('2026-03-02T11:03:04.005Z');
    clock.set('2027-01-01T00:00:00.000Z');
    expect(container.clock.now().getUTCFullYear()).toBe(2027);
    expect(container.ids.next()).toBe('00000000-0000-7000-8000-000000000001');
    expect(container.ids.next()).toBe('00000000-0000-7000-8000-000000000002');
  });

  it('builds an app that answers health, readiness and meta requests', async () => {
    const container = createContainer(testConfig(), { logger: new MemoryLogger() });
    const health = await container.app.request('/healthz');
    expect(health.status).toBe(200);
    expect(health.headers.get('cache-control')).toBe('no-store');
    expect(await health.json()).toEqual({ status: 'ok' });

    const ready = await container.app.request('/readyz');
    expect(ready.status).toBe(200);
    expect(await ready.json()).toEqual({ status: 'ready', checks: [] });

    expect((await container.app.request('/api/v1/meta')).status).toBe(200);

    container.readiness.markShuttingDown();
    const stopping = await container.app.request('/readyz');
    expect(stopping.status).toBe(503);
    expect(await stopping.json()).toEqual({ status: 'shutting_down', checks: [] });

    await container.close();
    await container.close();
  });

  it('derives HTTP settings from the configuration', () => {
    const config = testConfig({
      WEB_ORIGIN: 'https://app.troupe.test, https://preview.troupe.test',
      TRUST_PROXY: 'true',
      RATE_LIMIT_PER_MINUTE: '120',
      HTTP_BODY_LIMIT_BYTES: '2048',
    });
    expect(httpSettings(config)).toEqual({
      webOrigins: ['https://app.troupe.test', 'https://preview.troupe.test'],
      bodyLimitBytes: 2048,
      trustProxy: true,
      rateLimit: { limit: 120, windowMs: 60_000 },
      idempotency: { ttlMs: 86_400_000, leaseMs: 60_000 },
    });
  });
});
