import { describe, expect, it } from 'vitest';
import { MemoryRateLimitStore } from '../../infra/memory-rate-limit-store.js';
import type { HealthCheck } from '../../ports/health.js';
import { ReadinessService } from '../../services/readiness.js';
import { FixedClock } from '../../testing/fixed-clock.js';
import { MemoryLogger } from '../../testing/memory-logger.js';
import { SequentialIds } from '../../testing/sequential-ids.js';
import { createApp } from '../app.js';

function appWith(checks: HealthCheck[], rateLimit = 100) {
  const logger = new MemoryLogger();
  const readiness = new ReadinessService(checks, logger);
  const app = createApp({
    clock: new FixedClock(),
    ids: new SequentialIds(),
    logger,
    rateLimitStore: new MemoryRateLimitStore(),
    readiness,
    settings: {
      webOrigins: [],
      bodyLimitBytes: 1024,
      trustProxy: false,
      rateLimit: { limit: rateLimit, windowMs: 60_000 },
    },
  });
  return { app, readiness };
}

describe('health routes', () => {
  it('answers liveness without running checks', async () => {
    let runs = 0;
    const { app } = appWith([
      {
        name: 'database',
        check: () => {
          runs += 1;
          return Promise.reject(new Error('down'));
        },
      },
    ]);
    const response = await app.request('/healthz');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok' });
    expect(runs).toBe(0);
  });

  it('answers 503 with the failing check names when a dependency is down', async () => {
    const { app } = appWith([
      {
        name: 'database',
        check: () => Promise.reject(new Error('password authentication failed')),
      },
    ]);
    const response = await app.request('/readyz');
    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({
      status: 'not_ready',
      checks: [{ name: 'database', status: 'failing' }],
    });
    expect(text).not.toContain('password');
  });

  it('answers 503 once shutdown has started', async () => {
    const { app, readiness } = appWith([]);
    expect((await app.request('/readyz')).status).toBe(200);
    readiness.markShuttingDown();
    expect((await app.request('/readyz')).status).toBe(503);
  });

  it('is not rate limited, so probes keep working under load', async () => {
    const { app } = appWith([], 1);
    for (let i = 0; i < 5; i += 1) {
      expect((await app.request('/healthz')).status).toBe(200);
      expect((await app.request('/readyz')).status).toBe(200);
    }
  });
});
