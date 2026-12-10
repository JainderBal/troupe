import type { EmailSource, EmailStatus, SuppressionReason } from '../domain/email.js';

/** One email, from the moment it is queued until it is purged. */
export interface StoredEmail {
  readonly id: string;
  /** The template it was rendered from, for example `invitation`. */
  readonly template: string;
  readonly source: EmailSource;
  /**
   * SHA-256 of the normalized address: what the throttle and the suppression list match on, and
   * all that is left of the address once a real provider has taken the email.
   */
  readonly recipientHash: string;
  /** The address and the content, until the email is finished and scrubbed (then null). */
  readonly to: string | null;
  readonly subject: string | null;
  readonly text: string | null;
  readonly html: string | null;
  readonly status: EmailStatus;
  /** The sender that took it (`resend`, `console`), once sent. */
  readonly provider: string | null;
  readonly providerMessageId: string | null;
  /** Why it was skipped or failed. Never contains the address. */
  readonly error: string | null;
  readonly createdAt: Date;
  /** When it was sent, skipped or failed. */
  readonly finishedAt: Date | null;
}

export interface NewEmail {
  readonly id: string;
  readonly template: string;
  readonly source: EmailSource;
  readonly recipientHash: string;
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
  readonly createdAt: Date;
}

/** How a queued email ended. */
export interface EmailOutcome {
  readonly status: Exclude<EmailStatus, 'queued'>;
  readonly provider: string | null;
  readonly providerMessageId: string | null;
  readonly error: string | null;
  readonly finishedAt: Date;
  /** Clear the address and the content, keeping the rest of the record. */
  readonly scrub: boolean;
}

/** Every email Troupe sends, so a job can send it after the unit that queued it commits. */
export interface EmailRepository {
  /** Stores a queued email. Inside a unit only: the email exists only if the unit commits. */
  insert(email: NewEmail): Promise<void>;
  get(id: string): Promise<StoredEmail | null>;
  /**
   * Records how a queued email ended. Returns false, changing nothing, when it is no longer
   * queued (an earlier attempt finished it).
   */
  finish(id: string, outcome: EmailOutcome): Promise<boolean>;
  /**
   * How many emails from `source` went to the recipient at or after `since`. Inside a unit only:
   * it first locks the recipient until the unit ends, so units deciding about the same recipient
   * take turns and a count cannot go stale before the unit's own email is stored.
   */
  countRecentForUpdate(recipientHash: string, source: EmailSource, since: Date): Promise<number>;
  /** The newest emails first (the development mailbox). */
  listRecent(limit: number): Promise<StoredEmail[]>;
  /** Deletes every email (the development mailbox), and returns how many. */
  deleteAll(): Promise<number>;
  /** Deletes emails queued before `before`, and returns how many. */
  purgeBefore(before: Date): Promise<number>;
  /** For the ops status (#59): how many emails failed at `since` or later. */
  countFailedSince(since: Date): Promise<number>;
}

export interface EmailSuppression {
  readonly recipientHash: string;
  readonly reason: SuppressionReason;
  readonly createdAt: Date;
}

/** Addresses that get no more email: unsubscribed, bounced or complained. */
export interface EmailSuppressionRepository {
  isSuppressed(recipientHash: string): Promise<boolean>;
  /** Adds the recipient. An existing entry is kept as it is, with its first reason and date. */
  suppress(entry: EmailSuppression): Promise<void>;
  /** Removes the recipient, and returns false when it was not suppressed. */
  remove(recipientHash: string): Promise<boolean>;
  /** For the ops status (#59): how many addresses were suppressed for `reasons` at `since` or later. */
  countSince(since: Date, reasons: readonly SuppressionReason[]): Promise<number>;
}
