import type { Clock } from '../ports/clock.js';
import type { IdempotencyStore } from '../ports/idempotency.js';
import type { Logger } from '../ports/logger.js';
import type { RateLimitStore } from '../ports/rate-limit.js';
import type { EmailRepository } from '../repositories/emails.js';
import type { OutboxRepository, ProcessedEventRepository } from '../repositories/outbox.js';
import { EMAIL_RETENTION_MS } from './email/email-service.js';

/** Relayed events are kept this long, so a reader can catch up on a stream after a while away. */
export const EVENT_RETENTION_MS = 30 * 24 * 60 * 60_000;

export interface MaintenanceDeps {
  readonly clock: Clock;
  readonly idempotencyStore: IdempotencyStore;
  readonly rateLimitStore: RateLimitStore;
  readonly outbox: OutboxRepository;
  readonly processed: ProcessedEventRepository;
  readonly emails: EmailRepository;
  readonly logger: Logger;
}

export interface PurgeResult {
  readonly idempotencyKeys: number;
  readonly rateLimitWindows: number;
  readonly outboxEvents: number;
  readonly processedEvents: number;
  readonly emails: number;
}

/** Housekeeping the worker runs on a schedule, so tables only hold rows that still matter. */
export class MaintenanceService {
  readonly #deps: MaintenanceDeps;

  constructor(deps: MaintenanceDeps) {
    this.#deps = deps;
  }

  /**
   * Deletes expired idempotency keys, ended rate-limit windows, events (with the records of who
   * processed them) relayed more than `EVENT_RETENTION_MS` ago, and emails queued more than
   * `EMAIL_RETENTION_MS` ago.
   */
  async purgeExpired(): Promise<PurgeResult> {
    const now = this.#deps.clock.now();
    const eventCutoff = new Date(now.getTime() - EVENT_RETENTION_MS);
    const emailCutoff = new Date(now.getTime() - EMAIL_RETENTION_MS);
    const [idempotencyKeys, rateLimitWindows, outboxEvents, processedEvents, emails] =
      await Promise.all([
        this.#deps.idempotencyStore.purgeExpired(now),
        this.#deps.rateLimitStore.purgeExpired(now),
        this.#deps.outbox.purgeRelayed(eventCutoff),
        this.#deps.processed.purgeBefore(eventCutoff),
        this.#deps.emails.purgeBefore(emailCutoff),
      ]);
    const result = { idempotencyKeys, rateLimitWindows, outboxEvents, processedEvents, emails };
    this.#deps.logger.info(result, 'expired rows purged');
    return result;
  }
}
