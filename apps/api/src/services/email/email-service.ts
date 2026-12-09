import { createHash } from 'node:crypto';
import {
  type EmailSource,
  normalizeEmailAddress,
  type SuppressionReason,
} from '../../domain/email.js';
import type { Clock } from '../../ports/clock.js';
import { EmailRejected, type EmailSender } from '../../ports/email.js';
import type { IdGenerator } from '../../ports/ids.js';
import type { JobQueue } from '../../ports/jobs.js';
import type { Logger } from '../../ports/logger.js';
import type {
  EmailOutcome,
  EmailRepository,
  EmailSuppressionRepository,
  StoredEmail,
} from '../../repositories/emails.js';
import { type UnitOfWork, UnitOfWorkRequiredError } from '../../repositories/unit-of-work.js';
import { type EmailTemplate, renderEmail } from './templates.js';

/** The job that sends one queued email. */
export const SEND_EMAIL_QUEUE = 'email.send';

export interface EmailThrottle {
  readonly limit: number;
  readonly windowMs: number;
}

/** One address gets at most this many public-form emails per window; more are dropped. */
export const PUBLIC_FORM_THROTTLE: EmailThrottle = { limit: 5, windowMs: 60 * 60_000 };
/** Emails are deleted this long after they were queued. */
export const EMAIL_RETENTION_MS = 30 * 24 * 60 * 60_000;
/** How many emails the development mailbox shows. */
export const MAILBOX_SIZE = 100;

export interface EmailRequest<T> {
  readonly to: string;
  readonly template: EmailTemplate<T>;
  readonly data: T;
  /** `public_form` when an anonymous visitor caused it; those are throttled. Default `app`. */
  readonly source?: EmailSource;
}

export type QueueResult =
  | { readonly queued: true; readonly emailId: string }
  | { readonly queued: false; readonly reason: 'suppressed' | 'throttled' | 'disabled' };

export interface EmailServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly emails: EmailRepository;
  readonly suppressions: EmailSuppressionRepository;
  readonly jobs: JobQueue;
  readonly sender: EmailSender;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger: Logger;
  /**
   * Keep the address and content of finished emails, for the development mailbox. Off in
   * production, where a sent email keeps only its metadata and the recipient's hash.
   */
  readonly keepContent: boolean;
  /**
   * Troupe sends no email (`EMAIL_MODE=disabled`, #32): `queue` keeps nothing and says so, and an
   * email queued before is skipped. Default false.
   */
  readonly disabled?: boolean;
  readonly publicFormThrottle?: EmailThrottle;
}

/**
 * All email goes through here. `queue` stores the rendered email and enqueues its send job in the
 * caller's unit of work, so nothing is sent for a change that rolls back. The job calls `deliver`,
 * which hands the email to the provider outside any transaction.
 */
export class EmailService {
  readonly #deps: EmailServiceDeps;
  readonly #throttle: EmailThrottle;

  constructor(deps: EmailServiceDeps) {
    this.#deps = deps;
    this.#throttle = deps.publicFormThrottle ?? PUBLIC_FORM_THROTTLE;
  }

  /**
   * Queues an email in the current unit of work. Suppressed addresses are skipped, and so are
   * public-form emails past the throttle and every email while email is disabled; skips are
   * logged (without the address) and reported in the result, and the caller carries on as if the
   * email went out, unless it has another way to reach the person.
   *
   * @throws Validation when `to` is not an email address.
   */
  async queue<T>(request: EmailRequest<T>): Promise<QueueResult> {
    const { unitOfWork, emails, suppressions, jobs, clock, ids } = this.#deps;
    if (!unitOfWork.isActive()) throw new UnitOfWorkRequiredError('EmailService.queue');

    const to = request.to.trim();
    const recipientHash = recipientHashOf(to);
    const source = request.source ?? 'app';
    const template = request.template.name;
    if (this.#deps.disabled === true) {
      this.#logSkip('disabled', template, recipientHash);
      return { queued: false, reason: 'disabled' };
    }
    if (await suppressions.isSuppressed(recipientHash)) {
      this.#logSkip('suppressed', template, recipientHash);
      return { queued: false, reason: 'suppressed' };
    }

    const now = clock.now();
    if (source === 'public_form') {
      const since = new Date(now.getTime() - this.#throttle.windowMs);
      const recent = await emails.countRecentForUpdate(recipientHash, source, since);
      if (recent >= this.#throttle.limit) {
        this.#logSkip('throttled', template, recipientHash);
        return { queued: false, reason: 'throttled' };
      }
    }

    const emailId = ids.next();
    await emails.insert({
      id: emailId,
      template,
      source,
      recipientHash,
      to,
      ...renderEmail(request.template, request.data),
      createdAt: now,
    });
    await jobs.enqueue(SEND_EMAIL_QUEUE, { emailId }, { key: emailId });
    return { queued: true, emailId };
  }

  /**
   * Sends a queued email; the send job calls it, outside any unit of work. An email that is
   * missing or already finished is left alone, and one whose address was suppressed since it was
   * queued is skipped. When the provider refuses it, or `lastAttempt` fails, the email is marked
   * failed. Errors are rethrown, so the job retries or fails: `EmailRejected` for a refusal.
   */
  async deliver(
    emailId: string,
    { lastAttempt }: { readonly lastAttempt: boolean },
  ): Promise<void> {
    const { unitOfWork, emails, suppressions, sender, logger } = this.#deps;
    if (unitOfWork.isActive()) {
      throw new Error('EmailService.deliver calls the email provider, so it runs outside a unit.');
    }

    const email = await emails.get(emailId);
    if (!email) {
      logger.warn({ emailId, reason: 'missing' }, 'email skipped');
      return;
    }
    if (email.status !== 'queued') return;
    if (this.#deps.disabled === true) {
      this.#logSkip('disabled', email.template, email.recipientHash);
      await this.#finish(email, { status: 'skipped', error: 'Email is turned off.' });
      return;
    }
    if (await suppressions.isSuppressed(email.recipientHash)) {
      this.#logSkip('suppressed', email.template, email.recipientHash);
      await this.#finish(email, { status: 'skipped', error: 'The address is suppressed.' });
      return;
    }
    if (email.to === null || email.subject === null || email.text === null || email.html === null) {
      await this.#finish(email, { status: 'failed', error: 'The email has no content.' });
      return;
    }

    let providerMessageId: string;
    try {
      ({ providerMessageId } = await sender.send({
        to: email.to,
        subject: email.subject,
        text: email.text,
        html: email.html,
        idempotencyKey: email.id,
      }));
    } catch (error) {
      if (error instanceof EmailRejected || lastAttempt) {
        await this.#finish(email, {
          status: 'failed',
          error: error instanceof Error ? error.message : String(error),
        });
      }
      throw error;
    }
    await this.#finish(email, { status: 'sent', provider: sender.name, providerMessageId });
    logger.info(
      { emailId, template: email.template, provider: sender.name, providerMessageId },
      'email sent',
    );
  }

  /** Stops all email to `address` (unsubscribe, bounce, complaint). */
  async suppress(address: string, reason: SuppressionReason): Promise<void> {
    const recipientHash = recipientHashOf(address);
    await this.#deps.suppressions.suppress({
      recipientHash,
      reason,
      createdAt: this.#deps.clock.now(),
    });
    this.#deps.logger.info(
      { reason, recipient: shortHash(recipientHash) },
      'email address suppressed',
    );
  }

  /** Lets `address` receive email again. Returns false when it was not suppressed. */
  unsuppress(address: string): Promise<boolean> {
    return this.#deps.suppressions.remove(recipientHashOf(address));
  }

  /** The newest emails, in full where kept, for the development mailbox. */
  mailbox(): Promise<StoredEmail[]> {
    return this.#deps.emails.listRecent(MAILBOX_SIZE);
  }

  /** Empties the development mailbox. */
  clearMailbox(): Promise<number> {
    return this.#deps.emails.deleteAll();
  }

  async #finish(
    email: StoredEmail,
    outcome: Pick<EmailOutcome, 'status'> & Partial<Omit<EmailOutcome, 'finishedAt' | 'scrub'>>,
  ): Promise<void> {
    const { unitOfWork, emails, clock, keepContent } = this.#deps;
    await unitOfWork.run(() =>
      emails.finish(email.id, {
        provider: null,
        providerMessageId: null,
        error: null,
        ...outcome,
        finishedAt: clock.now(),
        scrub: !keepContent,
      }),
    );
  }

  #logSkip(
    reason: 'suppressed' | 'throttled' | 'disabled',
    template: string,
    recipientHash: string,
  ): void {
    const fields = { reason, template, recipient: shortHash(recipientHash) };
    if (reason === 'throttled') this.#deps.logger.warn(fields, 'email skipped');
    else this.#deps.logger.info(fields, 'email skipped');
  }
}

/** SHA-256 of the normalized address. */
export function recipientHashOf(address: string): string {
  return createHash('sha256').update(normalizeEmailAddress(address)).digest('hex');
}

/** Enough of the hash to tell recipients apart in logs, which never get the address itself. */
function shortHash(recipientHash: string): string {
  return recipientHash.slice(0, 12);
}
