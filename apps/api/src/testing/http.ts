import type { OpenAPIHono } from '@hono/zod-openapi';
import { createApp } from '../http/app.js';
import type { AppEnv, HttpDeps, HttpSettings } from '../http/types.js';
import { MemoryRateLimitStore } from '../infra/memory-rate-limit-store.js';
import type { RateLimitStore } from '../ports/rate-limit.js';
import { ReadinessService } from '../services/readiness.js';
import { FixedClock } from './fixed-clock.js';
import { MemoryLogger } from './memory-logger.js';
import { SequentialIds } from './sequential-ids.js';

export const TEST_WEB_ORIGIN = 'https://app.troupe.test';

export function testHttpSettings(overrides: Partial<HttpSettings> = {}): HttpSettings {
  return {
    webOrigins: [TEST_WEB_ORIGIN],
    bodyLimitBytes: 1024,
    trustProxy: true,
    rateLimit: { limit: 100, windowMs: 60_000 },
    ...overrides,
  };
}

export interface TestAppOptions {
  readonly rateLimitStore?: RateLimitStore;
  readonly readiness?: ReadinessService;
  readonly settings?: Partial<HttpSettings>;
}

export interface TestApp {
  readonly app: OpenAPIHono<AppEnv>;
  readonly clock: FixedClock;
  readonly logger: MemoryLogger;
}

/**
 * The real HTTP app (every middleware, the error mapping, the OpenAPI document) with memory
 * adapters, a fixed clock and sequential ids. Tests add their own routes to it.
 */
export function createTestApp(options: TestAppOptions = {}): TestApp {
  const clock = new FixedClock('2026-02-01T10:00:00.000Z');
  const logger = new MemoryLogger();
  const deps: HttpDeps = {
    clock,
    ids: new SequentialIds(),
    logger,
    rateLimitStore: options.rateLimitStore ?? new MemoryRateLimitStore(),
    readiness: options.readiness ?? new ReadinessService([], logger),
    settings: testHttpSettings(options.settings),
  };
  return { app: createApp(deps), clock, logger };
}
