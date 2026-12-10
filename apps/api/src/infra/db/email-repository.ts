import { and, count, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import type { EmailSource, SuppressionReason } from '../../domain/email.js';
import type {
  EmailOutcome,
  EmailRepository,
  EmailSuppression,
  EmailSuppressionRepository,
  NewEmail,
  StoredEmail,
} from '../../repositories/emails.js';
import { emailSuppressions, emails } from './schema/email.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

/**
 * The first key of the two-key advisory lock on a recipient; the second is a hash of the
 * recipient. Two recipients can share a lock now and then, which only makes them take turns.
 */
const RECIPIENT_LOCK_CLASS = 7_204_003;

type EmailRow = typeof emails.$inferSelect;

export class PostgresEmailRepository implements EmailRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insert(email: NewEmail): Promise<void> {
    const tx = this.#uow.transaction('EmailRepository.insert');
    await tx.insert(emails).values({
      id: email.id,
      template: email.template,
      source: email.source,
      recipientHash: email.recipientHash,
      toAddress: email.to,
      subject: email.subject,
      textBody: email.text,
      htmlBody: email.html,
      status: 'queued',
      createdAt: email.createdAt,
    });
  }

  async get(id: string): Promise<StoredEmail | null> {
    const [row] = await this.#uow.executor().select().from(emails).where(eq(emails.id, id));
    return row ? toStoredEmail(row) : null;
  }

  async finish(id: string, outcome: EmailOutcome): Promise<boolean> {
    const result = await this.#uow
      .executor()
      .update(emails)
      .set({
        status: outcome.status,
        provider: outcome.provider,
        providerMessageId: outcome.providerMessageId,
        error: outcome.error,
        finishedAt: outcome.finishedAt,
        ...(outcome.scrub
          ? { toAddress: null, subject: null, textBody: null, htmlBody: null }
          : {}),
      })
      .where(and(eq(emails.id, id), eq(emails.status, 'queued')));
    return (result.rowCount ?? 0) > 0;
  }

  async countRecentForUpdate(
    recipientHash: string,
    source: EmailSource,
    since: Date,
  ): Promise<number> {
    const tx = this.#uow.transaction('EmailRepository.countRecentForUpdate');
    await tx.execute(
      sql`select pg_advisory_xact_lock(${RECIPIENT_LOCK_CLASS}, hashtext(${recipientHash}))`,
    );
    const [row] = await tx
      .select({ count: count() })
      .from(emails)
      .where(
        and(
          eq(emails.recipientHash, recipientHash),
          eq(emails.source, source),
          gte(emails.createdAt, since),
        ),
      );
    return row?.count ?? 0;
  }

  async listRecent(limit: number): Promise<StoredEmail[]> {
    const rows = await this.#uow
      .executor()
      .select()
      .from(emails)
      .orderBy(desc(emails.createdAt), desc(emails.id))
      .limit(limit);
    return rows.map(toStoredEmail);
  }

  async deleteAll(): Promise<number> {
    const deleted = await this.#uow.executor().delete(emails);
    return deleted.rowCount ?? 0;
  }

  async purgeBefore(before: Date): Promise<number> {
    const purged = await this.#uow.executor().delete(emails).where(lt(emails.createdAt, before));
    return purged.rowCount ?? 0;
  }

  async countFailedSince(since: Date): Promise<number> {
    const [row] = await this.#uow
      .executor()
      .select({ count: count() })
      .from(emails)
      .where(and(eq(emails.status, 'failed'), gte(emails.finishedAt, since)));
    return row?.count ?? 0;
  }
}

function toStoredEmail(row: EmailRow): StoredEmail {
  return {
    id: row.id,
    template: row.template,
    source: row.source,
    recipientHash: row.recipientHash,
    to: row.toAddress,
    subject: row.subject,
    text: row.textBody,
    html: row.htmlBody,
    status: row.status,
    provider: row.provider,
    providerMessageId: row.providerMessageId,
    error: row.error,
    createdAt: row.createdAt,
    finishedAt: row.finishedAt,
  };
}

export class PostgresEmailSuppressionRepository implements EmailSuppressionRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async isSuppressed(recipientHash: string): Promise<boolean> {
    const rows = await this.#uow
      .executor()
      .select({ recipientHash: emailSuppressions.recipientHash })
      .from(emailSuppressions)
      .where(eq(emailSuppressions.recipientHash, recipientHash));
    return rows.length > 0;
  }

  async suppress(entry: EmailSuppression): Promise<void> {
    await this.#uow
      .executor()
      .insert(emailSuppressions)
      .values({
        recipientHash: entry.recipientHash,
        reason: entry.reason,
        createdAt: entry.createdAt,
      })
      .onConflictDoNothing();
  }

  async remove(recipientHash: string): Promise<boolean> {
    const removed = await this.#uow
      .executor()
      .delete(emailSuppressions)
      .where(eq(emailSuppressions.recipientHash, recipientHash));
    return (removed.rowCount ?? 0) > 0;
  }

  async countSince(since: Date, reasons: readonly SuppressionReason[]): Promise<number> {
    if (reasons.length === 0) return 0;
    const [row] = await this.#uow
      .executor()
      .select({ count: count() })
      .from(emailSuppressions)
      .where(
        and(
          inArray(emailSuppressions.reason, [...reasons]),
          gte(emailSuppressions.createdAt, since),
        ),
      );
    return row?.count ?? 0;
  }
}
