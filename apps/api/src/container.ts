import type { OpenAPIHono } from '@hono/zod-openapi';
import { appInfo } from './app-info.js';
import { type Config, ConfigError, loadConfig } from './config/env.js';
import { createApp } from './http/app.js';
import type { AppEnv, HttpSettings } from './http/types.js';
import { MemoryRateLimitStore } from './infra/memory-rate-limit-store.js';
import { createPinoLogger } from './infra/pino-logger.js';
import { systemClock } from './infra/system-clock.js';
import { UuidV7Generator } from './infra/uuid-v7.js';
import type { Clock } from './ports/clock.js';
import type { HealthCheck } from './ports/health.js';
import type { IdGenerator } from './ports/ids.js';
import type { Logger } from './ports/logger.js';
import { ReadinessService } from './services/readiness.js';

/**
 * The composition root: the one place that reads configuration, picks concrete implementations
 * (infra adapters, memory or Postgres repositories) and wires them into services, controllers and
 * jobs. Everything else receives its dependencies as arguments.
 */
export interface Container {
  readonly config: Config;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger: Logger;
  readonly readiness: ReadinessService;
  readonly app: OpenAPIHono<AppEnv>;
  /** Releases resources (database pools, queues) in reverse order of creation. */
  close(): Promise<void>;
}

/** Replacements for tests and scripts. */
export interface ContainerOverrides {
  readonly clock?: Clock;
  readonly ids?: IdGenerator;
  readonly logger?: Logger;
}

export function httpSettings(config: Config): HttpSettings {
  return {
    webOrigins: config.http.webOrigins,
    bodyLimitBytes: config.http.bodyLimitBytes,
    trustProxy: config.http.trustProxy,
    rateLimit: { limit: config.http.rateLimitPerMinute, windowMs: 60_000 },
  };
}

export function createContainer(config: Config, overrides: ContainerOverrides = {}): Container {
  const clock = overrides.clock ?? systemClock;
  const ids = overrides.ids ?? new UuidV7Generator();
  const logger =
    overrides.logger ??
    createPinoLogger({ level: config.logLevel, base: { service: appInfo.name, env: config.env } });

  // Adapters push their readiness checks and their cleanup here as they are added (#5 onwards).
  const healthChecks: HealthCheck[] = [];
  const closers: (() => Promise<void>)[] = [];

  const readiness = new ReadinessService(healthChecks, logger);
  const app = createApp({
    clock,
    ids,
    logger,
    rateLimitStore: new MemoryRateLimitStore(),
    readiness,
    settings: httpSettings(config),
  });

  let closed: Promise<void> | undefined;
  return {
    config,
    clock,
    ids,
    logger,
    readiness,
    app,
    close() {
      closed ??= (async () => {
        for (const close of closers.reverse()) await close();
      })();
      return closed;
    },
  };
}

/**
 * Loads the configuration for an entry point. On problems it prints the list (names and reasons,
 * never values) to stderr and exits with status 1.
 */
export function loadConfigOrExit(env: NodeJS.ProcessEnv = process.env): Config {
  try {
    return loadConfig(env);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
}
