import { MemoryJobQueue } from '../infra/memory-job-queue.js';
import type { Clock } from '../ports/clock.js';
import type { EmailSender, OutgoingEmail, SentEmail } from '../ports/email.js';
import type { IdGenerator } from '../ports/ids.js';
import type { QueueSpec } from '../ports/jobs.js';
import type { Logger } from '../ports/logger.js';
import {
  MemoryEmailRepository,
  MemoryEmailSuppressionRepository,
} from '../repositories/memory/emails.js';
import { MemoryStore } from '../repositories/memory/store.js';
import { MemoryUnitOfWork } from '../repositories/memory/unit-of-work.js';
import { EmailService, type EmailThrottle } from '../services/email/email-service.js';

/**
 * A sender that keeps what it is given. `failWith` makes the next sends throw (one error per
 * send, in order) before it goes back to accepting.
 */
export class RecordingEmailSender implements EmailSender {
  readonly name = 'recording';
  readonly sent: OutgoingEmail[] = [];
  readonly #failures: Error[] = [];

  failWith(...errors: Error[]): void {
    this.#failures.push(...errors);
  }

  send(email: OutgoingEmail): Promise<SentEmail> {
    const failure = this.#failures.shift();
    if (failure) return Promise.reject(failure);
    this.sent.push(email);
    return Promise.resolve({ providerMessageId: `message-${this.sent.length}` });
  }
}

export interface MemoryEmailOptions {
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger: Logger;
  readonly queues?: readonly QueueSpec[];
  readonly keepContent?: boolean;
  readonly publicFormThrottle?: EmailThrottle;
  /** Email is turned off (`EMAIL_MODE=disabled`): nothing is queued or sent. */
  readonly disabled?: boolean;
  /** Share another service's store and unit of work, so it can queue email in its units. */
  readonly store?: MemoryStore;
  readonly unitOfWork?: MemoryUnitOfWork;
}

/** An email service on memory stores and a memory job queue, with a recording sender. */
export function createMemoryEmail(options: MemoryEmailOptions) {
  const { clock, ids, logger } = options;
  const store = options.store ?? new MemoryStore();
  const unitOfWork = options.unitOfWork ?? new MemoryUnitOfWork(store, logger);
  const emails = new MemoryEmailRepository(store, unitOfWork);
  const suppressions = new MemoryEmailSuppressionRepository(store);
  const jobs = new MemoryJobQueue({
    clock,
    ids,
    logger,
    unitOfWork,
    queues: options.queues ?? [
      { name: 'email.send', attempts: 6, retryDelaySeconds: 30, timeoutSeconds: 60 },
    ],
  });
  const sender = new RecordingEmailSender();
  const email = new EmailService({
    unitOfWork,
    emails,
    suppressions,
    jobs,
    sender,
    clock,
    ids,
    logger,
    keepContent: options.keepContent ?? true,
    publicFormThrottle: options.publicFormThrottle,
    disabled: options.disabled,
  });
  return { store, unitOfWork, emails, suppressions, jobs, sender, email };
}
