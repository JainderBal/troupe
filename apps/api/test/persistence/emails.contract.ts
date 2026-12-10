import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { SuppressionReason } from '../../src/domain/email.js';
import type {
  EmailRepository,
  EmailSuppressionRepository,
  NewEmail,
} from '../../src/repositories/emails.js';
import { type UnitOfWork, UnitOfWorkRequiredError } from '../../src/repositories/unit-of-work.js';
import { SequentialIds } from '../../src/testing/sequential-ids.js';

export interface EmailHarness {
  readonly emails: EmailRepository;
  readonly suppressions: EmailSuppressionRepository;
  readonly uow: UnitOfWork;
}

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

/** The contract every email store passes. `create` returns empty repositories for each test. */
export function emailContract(name: string, create: () => Promise<EmailHarness>): void {
  describe(`EmailRepository contract (${name})`, () => {
    let emails: EmailRepository;
    let suppressions: EmailSuppressionRepository;
    let uow: UnitOfWork;
    let ids: SequentialIds;
    const at = new Date('2026-02-01T10:00:00.000Z');
    const minutes = (n: number) => new Date(at.getTime() + n * 60_000);

    beforeEach(async () => {
      ({ emails, suppressions, uow } = await create());
      ids = new SequentialIds();
    });

    function email(overrides: Partial<NewEmail> = {}): NewEmail {
      return {
        id: ids.next(),
        template: 'invitation',
        source: 'app',
        recipientHash: 'recipient-1',
        to: 'ada@example.com',
        subject: 'You are invited',
        text: 'Join the project.',
        html: '<p>Join the project.</p>',
        createdAt: at,
        ...overrides,
      };
    }

    const insert = (...rows: NewEmail[]) =>
      uow.run(async () => {
        for (const row of rows) await emails.insert(row);
      });

    it('refuses to store or count for a decision outside a unit of work', async () => {
      await expect(emails.insert(email())).rejects.toBeInstanceOf(UnitOfWorkRequiredError);
      await expect(emails.countRecentForUpdate('recipient-1', 'app', at)).rejects.toBeInstanceOf(
        UnitOfWorkRequiredError,
      );
    });

    it('stores a queued email only if its unit commits', async () => {
      const kept = email();
      const lost = email();
      await insert(kept);
      await expect(
        uow.run(async () => {
          await emails.insert(lost);
          throw new Error('rule broken');
        }),
      ).rejects.toThrow('rule broken');

      expect(await emails.get(lost.id)).toBeNull();
      expect(await emails.get(kept.id)).toEqual({
        ...kept,
        status: 'queued',
        provider: null,
        providerMessageId: null,
        error: null,
        finishedAt: null,
      });
    });

    it('finishes a queued email once, clearing the address and content when asked', async () => {
      const scrubbed = email();
      const kept = email();
      await insert(scrubbed, kept);
      const sent = {
        status: 'sent',
        provider: 'resend',
        providerMessageId: 'message-1',
        error: null,
        finishedAt: minutes(1),
        scrub: true,
      } as const;

      expect(await emails.finish(scrubbed.id, sent)).toBe(true);
      expect(await emails.get(scrubbed.id)).toMatchObject({
        status: 'sent',
        provider: 'resend',
        providerMessageId: 'message-1',
        finishedAt: minutes(1),
        recipientHash: 'recipient-1',
        to: null,
        subject: null,
        text: null,
        html: null,
      });
      expect(
        await emails.finish(scrubbed.id, { ...sent, status: 'failed', error: 'too late' }),
      ).toBe(false);
      expect((await emails.get(scrubbed.id))?.status).toBe('sent');

      expect(
        await emails.finish(kept.id, {
          status: 'failed',
          provider: null,
          providerMessageId: null,
          error: 'Resend refused the email (422 validation_error)',
          finishedAt: minutes(2),
          scrub: false,
        }),
      ).toBe(true);
      expect(await emails.get(kept.id)).toMatchObject({
        status: 'failed',
        error: 'Resend refused the email (422 validation_error)',
        to: 'ada@example.com',
        subject: 'You are invited',
        text: 'Join the project.',
        html: '<p>Join the project.</p>',
      });
      expect(await emails.finish(randomUUID(), sent)).toBe(false);
    });

    it('counts recent emails by recipient, source and time', async () => {
      await insert(
        email({ source: 'public_form', createdAt: minutes(0) }),
        email({ source: 'public_form', createdAt: minutes(10) }),
        email({ source: 'public_form', createdAt: minutes(20) }),
        email({ source: 'app', createdAt: minutes(20) }),
        email({ source: 'public_form', recipientHash: 'recipient-2', createdAt: minutes(20) }),
      );
      const count = (since: Date, hash = 'recipient-1') =>
        uow.run(() => emails.countRecentForUpdate(hash, 'public_form', since));
      expect(await count(minutes(0))).toBe(3);
      expect(await count(minutes(10))).toBe(2);
      expect(await count(minutes(21))).toBe(0);
      expect(await count(minutes(0), 'recipient-2')).toBe(1);
      expect(await count(minutes(0), 'recipient-3')).toBe(0);
    });

    it('makes units counting for the same recipient take turns', async () => {
      const firstCounted = gate();
      const release = gate();
      const first = uow.run(async () => {
        const count = await emails.countRecentForUpdate('recipient-1', 'public_form', at);
        firstCounted.open();
        await release.opened;
        await emails.insert(email({ source: 'public_form' }));
        return count;
      });
      await firstCounted.opened;
      const second = uow.run(() => emails.countRecentForUpdate('recipient-1', 'public_form', at));
      // The second count must wait for the first unit, not finish while it is still open.
      await new Promise((resolve) => setTimeout(resolve, 50));
      release.open();
      expect(await first).toBe(0);
      expect(await second).toBe(1);
    });

    it('lists the newest emails first, deletes them all and purges old ones', async () => {
      const oldest = email({ createdAt: minutes(0) });
      const middle = email({ createdAt: minutes(5) });
      const newest = email({ createdAt: minutes(5) });
      await insert(oldest, middle, newest);

      expect((await emails.listRecent(2)).map((row) => row.id)).toEqual([newest.id, middle.id]);
      expect(await emails.purgeBefore(minutes(5))).toBe(1);
      expect(await emails.get(oldest.id)).toBeNull();
      expect(await emails.deleteAll()).toBe(2);
      expect(await emails.listRecent(10)).toEqual([]);
    });

    it('counts the emails that failed since a time (#59)', async () => {
      const [early, late, delivered, queued] = [email(), email(), email(), email()];
      await insert(early, late, delivered, queued);
      const failed = (finishedAt: Date) =>
        ({
          status: 'failed',
          provider: 'resend',
          providerMessageId: null,
          error: 'Resend refused the email (422 validation_error)',
          finishedAt,
          scrub: false,
        }) as const;
      await emails.finish(early.id, failed(minutes(1)));
      await emails.finish(late.id, failed(minutes(10)));
      await emails.finish(delivered.id, {
        status: 'sent',
        provider: 'resend',
        providerMessageId: 'message-1',
        error: null,
        finishedAt: minutes(10),
        scrub: true,
      });

      expect(await emails.countFailedSince(minutes(1))).toBe(2);
      expect(await emails.countFailedSince(minutes(2))).toBe(1);
      expect(await emails.countFailedSince(minutes(11))).toBe(0);
    });

    it('counts the addresses suppressed for some reasons since a time (#59)', async () => {
      const suppress = (recipientHash: string, reason: SuppressionReason, minute: number) =>
        suppressions.suppress({ recipientHash, reason, createdAt: minutes(minute) });
      await suppress('recipient-1', 'bounced', 0);
      await suppress('recipient-2', 'complained', 5);
      await suppress('recipient-3', 'unsubscribed', 5);
      await suppress('recipient-4', 'bounced', 10);

      expect(await suppressions.countSince(minutes(0), ['bounced', 'complained'])).toBe(3);
      expect(await suppressions.countSince(minutes(5), ['bounced', 'complained'])).toBe(2);
      expect(await suppressions.countSince(minutes(5), ['unsubscribed'])).toBe(1);
      expect(await suppressions.countSince(minutes(0), [])).toBe(0);
    });

    it('suppresses an address until it is removed', async () => {
      expect(await suppressions.isSuppressed('recipient-1')).toBe(false);
      await suppressions.suppress({
        recipientHash: 'recipient-1',
        reason: 'bounced',
        createdAt: at,
      });
      await suppressions.suppress({
        recipientHash: 'recipient-1',
        reason: 'unsubscribed',
        createdAt: minutes(1),
      });
      expect(await suppressions.isSuppressed('recipient-1')).toBe(true);
      expect(await suppressions.isSuppressed('recipient-2')).toBe(false);
      expect(await suppressions.remove('recipient-1')).toBe(true);
      expect(await suppressions.remove('recipient-1')).toBe(false);
      expect(await suppressions.isSuppressed('recipient-1')).toBe(false);
    });
  });
}
