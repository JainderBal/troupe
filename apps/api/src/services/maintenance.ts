import type { Clock } from '../ports/clock.js';
import type { IdempotencyStore } from '../ports/idempotency.js';
import type { Logger } from '../ports/logger.js';
import type { RateLimitStore } from '../ports/rate-limit.js';

export interface MaintenanceDeps {
  readonly clock: Clock;
  readonly idempotencyStore: IdempotencyStore;
  readonly rateLimitStore: RateLimitStore;
  readonly logger: Logger;
}

export interface PurgeResult {
  readonly idempotencyKeys: number;
  readonly rateLimitWindows: number;
}

/** Housekeeping the worker runs on a schedule, so tables only hold rows that still matter. */
export class MaintenanceService {
  readonly #deps: MaintenanceDeps;

  constructor(deps: MaintenanceDeps) {
    this.#deps = deps;
  }

  /** Deletes expired idempotency keys and ended rate-limit windows. */
  async purgeExpired(): Promise<PurgeResult> {
    const now = this.#deps.clock.now();
    const [idempotencyKeys, rateLimitWindows] = await Promise.all([
      this.#deps.idempotencyStore.purgeExpired(now),
      this.#deps.rateLimitStore.purgeExpired(now),
    ]);
    this.#deps.logger.info(
      { idempotencyKeys, rateLimitWindows },
      'expired request-safety rows purged',
    );
    return { idempotencyKeys, rateLimitWindows };
  }
}
