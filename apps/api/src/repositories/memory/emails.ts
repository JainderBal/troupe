import type { EmailSource, SuppressionReason } from '../../domain/email.js';
import type {
  EmailOutcome,
  EmailRepository,
  EmailSuppression,
  EmailSuppressionRepository,
  NewEmail,
  StoredEmail,
} from '../emails.js';
import { type UnitOfWork, UnitOfWorkRequiredError } from '../unit-of-work.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

/**
 * Emails in the memory store. Units run one at a time here, so the recipient lock of
 * `countRecentForUpdate` is held simply by being inside one.
 */
export class MemoryEmailRepository implements EmailRepository {
  readonly #store: MemoryStore;
  readonly #rows: MemoryTable<StoredEmail>;
  readonly #uow: UnitOfWork;

  constructor(store: MemoryStore, uow: UnitOfWork) {
    this.#store = store;
    this.#rows = new MemoryTable(store, 'emails');
    this.#uow = uow;
  }

  insert(email: NewEmail): Promise<void> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('EmailRepository.insert'));
    }
    this.#rows.insert({
      ...email,
      status: 'queued',
      provider: null,
      providerMessageId: null,
      error: null,
      finishedAt: null,
    });
    return Promise.resolve();
  }

  get(id: string): Promise<StoredEmail | null> {
    return Promise.resolve(this.#rows.get(id));
  }

  finish(id: string, outcome: EmailOutcome): Promise<boolean> {
    const email = this.#rows.get(id);
    if (email?.status !== 'queued') return Promise.resolve(false);
    const { scrub, ...result } = outcome;
    this.#rows.update({
      ...email,
      ...result,
      ...(scrub ? { to: null, subject: null, text: null, html: null } : {}),
    });
    return Promise.resolve(true);
  }

  countRecentForUpdate(recipientHash: string, source: EmailSource, since: Date): Promise<number> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('EmailRepository.countRecentForUpdate'));
    }
    const count = this.#rows
      .all()
      .filter(
        (email) =>
          email.recipientHash === recipientHash &&
          email.source === source &&
          email.createdAt.getTime() >= since.getTime(),
      ).length;
    return Promise.resolve(count);
  }

  listRecent(limit: number): Promise<StoredEmail[]> {
    const newestFirst = this.#rows
      .all()
      .sort(
        (a, b) =>
          b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
      );
    return Promise.resolve(newestFirst.slice(0, limit));
  }

  deleteAll(): Promise<number> {
    const rows = this.#store.table<StoredEmail>('emails');
    const deleted = rows.size;
    rows.clear();
    return Promise.resolve(deleted);
  }

  purgeBefore(before: Date): Promise<number> {
    const rows = this.#store.table<StoredEmail>('emails');
    let purged = 0;
    for (const [id, email] of rows) {
      if (email.createdAt.getTime() < before.getTime()) {
        rows.delete(id);
        purged += 1;
      }
    }
    return Promise.resolve(purged);
  }

  countFailedSince(since: Date): Promise<number> {
    const rows = this.#rows
      .all()
      .filter(
        (email) =>
          email.status === 'failed' &&
          email.finishedAt !== null &&
          email.finishedAt.getTime() >= since.getTime(),
      );
    return Promise.resolve(rows.length);
  }
}

export class MemoryEmailSuppressionRepository implements EmailSuppressionRepository {
  readonly #store: MemoryStore;

  constructor(store: MemoryStore) {
    this.#store = store;
  }

  #rows(): Map<string, EmailSuppression> {
    return this.#store.table<EmailSuppression>('email_suppressions');
  }

  isSuppressed(recipientHash: string): Promise<boolean> {
    return Promise.resolve(this.#rows().has(recipientHash));
  }

  suppress(entry: EmailSuppression): Promise<void> {
    const rows = this.#rows();
    if (!rows.has(entry.recipientHash)) rows.set(entry.recipientHash, structuredClone(entry));
    return Promise.resolve();
  }

  remove(recipientHash: string): Promise<boolean> {
    return Promise.resolve(this.#rows().delete(recipientHash));
  }

  countSince(since: Date, reasons: readonly SuppressionReason[]): Promise<number> {
    const rows = [...this.#rows().values()].filter(
      (entry) => reasons.includes(entry.reason) && entry.createdAt.getTime() >= since.getTime(),
    );
    return Promise.resolve(rows.length);
  }
}
