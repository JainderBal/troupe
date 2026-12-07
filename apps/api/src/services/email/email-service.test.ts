import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Validation } from '../../domain/errors.js';
import { EmailRejected } from '../../ports/email.js';
import { UnitOfWorkRequiredError } from '../../repositories/unit-of-work.js';
import { createMemoryEmail } from '../../testing/email.js';
import { FixedClock } from '../../testing/fixed-clock.js';
import { MemoryLogger } from '../../testing/memory-logger.js';
import { SequentialIds } from '../../testing/sequential-ids.js';
import {
  type EmailRequest,
  EmailService,
  recipientHashOf,
  SEND_EMAIL_QUEUE,
} from './email-service.js';
import { type EmailTemplate, markup } from './templates.js';

const invitation: EmailTemplate<{ project: string }> = {
  name: 'invitation',
  subject: ({ project }) => `Join ${project} on Troupe`,
  text: ({ project }) => `You are invited to ${project}.`,
  body: ({ project }) => markup`<p>You are invited to ${project}.</p>`,
};

const ADA = 'ada@example.com';
const ADA_HASH = createHash('sha256').update(ADA).digest('hex');

function setup(options: { keepContent?: boolean } = {}) {
  const clock = new FixedClock('2026-02-01T10:00:00.000Z');
  const logger = new MemoryLogger();
  const parts = createMemoryEmail({
    clock,
    ids: new SequentialIds(),
    logger,
    keepContent: options.keepContent,
    publicFormThrottle: { limit: 2, windowMs: 10 * 60_000 },
  });
  const request = (overrides: Partial<EmailRequest<{ project: string }>> = {}) => ({
    to: ADA,
    template: invitation,
    data: { project: 'Launch <Week>' },
    ...overrides,
  });
  const queue = (overrides: Partial<EmailRequest<{ project: string }>> = {}) =>
    parts.unitOfWork.run(() => parts.email.queue(request(overrides)));
  const queued = async (overrides: Partial<EmailRequest<{ project: string }>> = {}) => {
    const result = await queue(overrides);
    if (!result.queued) throw new Error(`expected the email to be queued, not ${result.reason}`);
    return result.emailId;
  };
  return { ...parts, clock, logger, queue, queued };
}

describe('EmailService.queue', () => {
  it('stores the rendered email and enqueues its send job when the unit commits', async () => {
    const { unitOfWork, email, emails, jobs } = setup();
    const emailId = await unitOfWork.run(async () => {
      const result = await email.queue({
        to: '  Ada@Example.com ',
        template: invitation,
        data: { project: 'Launch <Week>' },
      });
      expect(jobs.jobs).toEqual([]);
      return result.queued ? result.emailId : null;
    });

    expect(jobs.jobs.map((job) => [job.name, job.payload, job.key])).toEqual([
      [SEND_EMAIL_QUEUE, { emailId }, emailId],
    ]);
    const stored = await emails.get(emailId ?? '');
    expect(stored).toMatchObject({
      template: 'invitation',
      source: 'app',
      status: 'queued',
      recipientHash: ADA_HASH,
      to: 'Ada@Example.com',
      subject: 'Join Launch <Week> on Troupe',
      text: 'You are invited to Launch <Week>.\n\n-- \nTroupe\n',
    });
    expect(stored?.html).toContain('<p>You are invited to Launch &lt;Week&gt;.</p>');
  });

  it('leaves nothing behind when the unit rolls back', async () => {
    const { unitOfWork, email, emails, jobs } = setup();
    await expect(
      unitOfWork.run(async () => {
        await email.queue({ to: ADA, template: invitation, data: { project: 'Launch' } });
        throw new Error('rule broken');
      }),
    ).rejects.toThrow('rule broken');
    expect(jobs.jobs).toEqual([]);
    expect(await emails.listRecent(10)).toEqual([]);
  });

  it('needs a unit of work and an email address', async () => {
    const { email, queue } = setup();
    await expect(
      email.queue({ to: ADA, template: invitation, data: { project: 'Launch' } }),
    ).rejects.toBeInstanceOf(UnitOfWorkRequiredError);
    await expect(queue({ to: 'not an address' })).rejects.toBeInstanceOf(Validation);
  });

  it('skips a suppressed address and logs the skip without the address', async () => {
    const { email, emails, jobs, queue, logger } = setup();
    await email.suppress('ADA@example.com ', 'unsubscribed');
    expect(logger.find('email address suppressed')?.fields).toEqual({
      reason: 'unsubscribed',
      recipient: ADA_HASH.slice(0, 12),
    });

    expect(await queue()).toEqual({ queued: false, reason: 'suppressed' });
    expect(jobs.jobs).toEqual([]);
    expect(await emails.listRecent(10)).toEqual([]);
    const skip = logger.find('email skipped');
    expect(skip).toMatchObject({
      level: 'info',
      fields: { reason: 'suppressed', template: 'invitation', recipient: ADA_HASH.slice(0, 12) },
    });
    expect(JSON.stringify(logger.entries)).not.toContain('example.com');

    expect(await email.unsuppress(ADA)).toBe(true);
    expect(await email.unsuppress(ADA)).toBe(false);
    expect((await queue()).queued).toBe(true);
  });

  it('keeps and sends nothing while email is turned off, and skips what was queued before', async () => {
    const on = setup();
    const emailId = await on.queued();
    const off = new EmailService({
      unitOfWork: on.unitOfWork,
      emails: on.emails,
      suppressions: on.suppressions,
      jobs: on.jobs,
      sender: on.sender,
      clock: on.clock,
      ids: new SequentialIds(),
      logger: on.logger,
      keepContent: true,
      disabled: true,
    });

    const skipped = await on.unitOfWork.run(() =>
      off.queue({ to: ADA, template: invitation, data: { project: 'Launch' } }),
    );
    expect(skipped).toEqual({ queued: false, reason: 'disabled' });
    expect(on.jobs.jobs.map(({ payload }) => payload)).toEqual([{ emailId }]);
    expect((await on.emails.listRecent(10)).map(({ id }) => id)).toEqual([emailId]);
    expect(on.logger.find('email skipped')).toMatchObject({
      level: 'info',
      fields: { reason: 'disabled', template: 'invitation', recipient: ADA_HASH.slice(0, 12) },
    });

    await off.deliver(emailId, { lastAttempt: false });
    expect(on.sender.sent).toEqual([]);
    expect(await on.emails.get(emailId)).toMatchObject({
      status: 'skipped',
      error: 'Email is turned off.',
    });
  });

  it('drops public-form emails to one address past the throttle, within the window', async () => {
    const { queue, clock, logger } = setup();
    const publicForm = { source: 'public_form' } as const;
    expect((await queue(publicForm)).queued).toBe(true);
    clock.advance({ minutes: 5 });
    expect((await queue(publicForm)).queued).toBe(true);
    expect(await queue(publicForm)).toEqual({ queued: false, reason: 'throttled' });
    expect(logger.find('email skipped')).toMatchObject({
      level: 'warn',
      fields: { reason: 'throttled', template: 'invitation', recipient: ADA_HASH.slice(0, 12) },
    });

    // Other recipients, and emails caused by signed-in users, are not counted against it.
    expect((await queue({ ...publicForm, to: 'grace@example.com' })).queued).toBe(true);
    expect((await queue()).queued).toBe(true);

    // The window slides: just over 10 minutes on, the first email has left it.
    clock.advance({ minutes: 5 });
    expect((await queue(publicForm)).queued).toBe(false);
    clock.advance({ seconds: 1 });
    expect((await queue(publicForm)).queued).toBe(true);
    expect((await queue(publicForm)).queued).toBe(false);
  });
});

describe('EmailService.deliver', () => {
  it('hands the email to the sender once and records the message id', async () => {
    const { email, emails, sender, queued, logger, clock } = setup();
    const emailId = await queued();
    clock.advance({ seconds: 3 });

    await email.deliver(emailId, { lastAttempt: false });
    await email.deliver(emailId, { lastAttempt: false });

    expect(sender.sent).toEqual([
      {
        to: ADA,
        subject: 'Join Launch <Week> on Troupe',
        text: 'You are invited to Launch <Week>.\n\n-- \nTroupe\n',
        html: expect.stringContaining('Launch &lt;Week&gt;') as string,
        idempotencyKey: emailId,
      },
    ]);
    expect(await emails.get(emailId)).toMatchObject({
      status: 'sent',
      provider: 'recording',
      providerMessageId: 'message-1',
      finishedAt: clock.now(),
      to: ADA,
    });
    expect(logger.find('email sent')?.fields).toEqual({
      emailId,
      template: 'invitation',
      provider: 'recording',
      providerMessageId: 'message-1',
    });
  });

  it('clears the address and content of a sent email unless told to keep them', async () => {
    const { email, emails, queued } = setup({ keepContent: false });
    const emailId = await queued();
    await email.deliver(emailId, { lastAttempt: false });
    expect(await emails.get(emailId)).toMatchObject({
      status: 'sent',
      recipientHash: ADA_HASH,
      to: null,
      subject: null,
      text: null,
      html: null,
    });
  });

  it('skips an email whose address was suppressed after it was queued', async () => {
    const { email, emails, sender, queued } = setup();
    const emailId = await queued();
    await email.suppress(ADA, 'bounced');
    await email.deliver(emailId, { lastAttempt: false });
    expect(sender.sent).toEqual([]);
    expect(await emails.get(emailId)).toMatchObject({
      status: 'skipped',
      error: 'The address is suppressed.',
    });
  });

  it('marks a refused email failed and rethrows the refusal', async () => {
    const { email, emails, sender, queued } = setup();
    const emailId = await queued();
    sender.failWith(new EmailRejected('Resend refused the email (422 validation_error)'));
    await expect(email.deliver(emailId, { lastAttempt: false })).rejects.toBeInstanceOf(
      EmailRejected,
    );
    expect(await emails.get(emailId)).toMatchObject({
      status: 'failed',
      error: 'Resend refused the email (422 validation_error)',
    });
  });

  it('keeps an email queued after a failure worth retrying, until the last attempt', async () => {
    const { email, emails, sender, queued } = setup();
    const emailId = await queued();
    sender.failWith(new Error('Resend could not take the email (503 unknown_error)'));
    await expect(email.deliver(emailId, { lastAttempt: false })).rejects.toThrow('503');
    expect((await emails.get(emailId))?.status).toBe('queued');

    sender.failWith('timeout' as unknown as Error);
    await expect(email.deliver(emailId, { lastAttempt: true })).rejects.toBe('timeout');
    expect(await emails.get(emailId)).toMatchObject({ status: 'failed', error: 'timeout' });
  });

  it('leaves a missing email alone, and refuses to run inside a unit', async () => {
    const { email, unitOfWork, logger } = setup();
    const missing = new SequentialIds().next();
    await email.deliver(missing, { lastAttempt: false });
    expect(logger.find('email skipped')?.fields).toEqual({ emailId: missing, reason: 'missing' });
    await expect(
      unitOfWork.run(() => email.deliver(missing, { lastAttempt: false })),
    ).rejects.toThrow('runs outside a unit');
  });

  it('fails an email that lost its content while still queued', async () => {
    const { email, emails, store, queued, sender } = setup();
    const emailId = await queued();
    const rows = store.table<Record<string, unknown>>('emails');
    rows.set(emailId, { ...rows.get(emailId), subject: null });
    await email.deliver(emailId, { lastAttempt: false });
    expect(sender.sent).toEqual([]);
    expect(await emails.get(emailId)).toMatchObject({
      status: 'failed',
      error: 'The email has no content.',
    });
  });
});

describe('the development mailbox', () => {
  it('lists the newest emails first and empties', async () => {
    const { email, queued, clock } = setup();
    const first = await queued();
    clock.advance({ seconds: 1 });
    const second = await queued({ to: 'grace@example.com' });
    expect((await email.mailbox()).map((entry) => entry.id)).toEqual([second, first]);
    expect(await email.clearMailbox()).toBe(2);
    expect(await email.mailbox()).toEqual([]);
  });
});

describe('recipientHashOf', () => {
  it('hashes the normalized address', () => {
    expect(recipientHashOf(' ADA@example.com')).toBe(ADA_HASH);
  });
});
