import type { Clock } from '../ports/clock.js';
import type { IdempotencyStore } from '../ports/idempotency.js';
import type { IdGenerator } from '../ports/ids.js';
import type { Logger } from '../ports/logger.js';
import type { RateLimitStore } from '../ports/rate-limit.js';
import type { EmailService } from '../services/email/email-service.js';
import type { ReadinessService } from '../services/readiness.js';

/** Values every request handler can read from the Hono context. */
export interface AppVariables {
  requestId: string;
  logger: Logger;
  /** The signed-in user, once authentication (#10) has identified the caller. */
  userId?: string;
}

export interface AppEnv {
  Variables: AppVariables;
}

export interface HttpSettings {
  /** Serve the development-only routes (`/api/dev/*`). Never in production. */
  readonly devRoutes: boolean;
  /** Browser origins allowed to call the API (CORS), for example the web app's URL. */
  readonly webOrigins: readonly string[];
  /** Largest accepted request body, in bytes. */
  readonly bodyLimitBytes: number;
  /** Trust `X-Forwarded-For` for the client address (only behind a known proxy). */
  readonly trustProxy: boolean;
  /** Default limit per client address across `/api`. */
  readonly rateLimit: { readonly limit: number; readonly windowMs: number };
  /** `Idempotency-Key`: how long responses are replayed, and how long a running request holds its key. */
  readonly idempotency: { readonly ttlMs: number; readonly leaseMs: number };
}

/** Everything the HTTP layer needs, provided by the composition root. */
export interface HttpDeps {
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger: Logger;
  readonly idempotencyStore: IdempotencyStore;
  readonly rateLimitStore: RateLimitStore;
  readonly readiness: ReadinessService;
  readonly email: EmailService;
  readonly settings: HttpSettings;
}
