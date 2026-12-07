import type { OpenAPIHono } from '@hono/zod-openapi';
import { appInfo } from './app-info.js';
import { type Config, ConfigError, loadConfig } from './config/env.js';
import { createApp } from './http/app.js';
import type { AppEnv, HttpSettings } from './http/types.js';
import { createPostgresDatabase, type PostgresDatabase } from './infra/db/database.js';
import { PostgresIdempotencyStore } from './infra/db/idempotency-store.js';
import { PostgresRateLimitStore } from './infra/db/rate-limit-store.js';
import { PostgresUnitOfWork } from './infra/db/unit-of-work.js';
import { MemoryIdempotencyStore } from './infra/memory-idempotency-store.js';
import { MemoryRateLimitStore } from './infra/memory-rate-limit-store.js';
import { createPinoLogger } from './infra/pino-logger.js';
import { systemClock } from './infra/system-clock.js';
import { UuidV7Generator } from './infra/uuid-v7.js';
import type { Clock } from './ports/clock.js';
import type { HealthCheck } from './ports/health.js';
import type { IdempotencyStore } from './ports/idempotency.js';
import type { IdGenerator } from './ports/ids.js';
import type { Logger } from './ports/logger.js';
import type { RateLimitStore } from './ports/rate-limit.js';
import { MemoryStore } from './repositories/memory/store.js';
import { MemoryUnitOfWork } from './repositories/memory/unit-of-work.js';
import type { UnitOfWork } from './repositories/unit-of-work.js';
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
  readonly unitOfWork: UnitOfWork;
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
    idempotency: { ttlMs: IDEMPOTENCY_TTL_MS, leaseMs: IDEMPOTENCY_LEASE_MS },
  };
}

/** Responses to `Idempotency-Key` requests are replayed for a day. */
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60_000;
/** A request that has not finished after this long counts as abandoned, and a retry may run. */
export const IDEMPOTENCY_LEASE_MS = 60_000;

/**
 * Where data lives. Repositories are built from this: memory repositories share the store,
 * Postgres repositories share the unit of work (which knows the current transaction).
 */
type Persistence =
  | { readonly kind: 'memory'; readonly store: MemoryStore; readonly unitOfWork: MemoryUnitOfWork }
  | {
      readonly kind: 'postgres';
      readonly database: PostgresDatabase;
      readonly unitOfWork: PostgresUnitOfWork;
    };

interface RequestSafetyStores {
  readonly idempotencyStore: IdempotencyStore;
  readonly rateLimitStore: RateLimitStore;
}

/**
 * Stores behind the request-safety middleware. With Postgres they live in the database, so keys
 * and limits hold across every instance; they use the pool, never a request's unit of work.
 */
function createRequestSafetyStores(persistence: Persistence): RequestSafetyStores {
  if (persistence.kind === 'postgres') {
    const { db } = persistence.database;
    return {
      idempotencyStore: new PostgresIdempotencyStore(db),
      rateLimitStore: new PostgresRateLimitStore(db),
    };
  }
  return {
    idempotencyStore: new MemoryIdempotencyStore(),
    rateLimitStore: new MemoryRateLimitStore(),
  };
}

function createPersistence(config: Config, logger: Logger): Persistence {
  if (config.data.driver === 'postgres') {
    const database = createPostgresDatabase({ url: config.data.url.reveal(), logger });
    return { kind: 'postgres', database, unitOfWork: new PostgresUnitOfWork(database.db, logger) };
  }
  const store = new MemoryStore();
  return { kind: 'memory', store, unitOfWork: new MemoryUnitOfWork(store) };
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

  const persistence = createPersistence(config, logger);
  if (persistence.kind === 'postgres') {
    healthChecks.push(persistence.database.healthCheck);
    closers.push(() => persistence.database.close());
  }

  const { idempotencyStore, rateLimitStore } = createRequestSafetyStores(persistence);
  const readiness = new ReadinessService(healthChecks, logger);
  const app = createApp({
    clock,
    ids,
    logger,
    idempotencyStore,
    rateLimitStore,
    readiness,
    settings: httpSettings(config),
  });

  let closed: Promise<void> | undefined;
  return {
    config,
    clock,
    ids,
    logger,
    unitOfWork: persistence.unitOfWork,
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
