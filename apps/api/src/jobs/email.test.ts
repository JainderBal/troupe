import { describe, expect, it } from 'vitest';
import { EmailRejected } from '../ports/email.js';
import type { EmailRequest } from '../services/email/email-service.js';
import { type EmailTemplate, markup } from '../services/email/templates.js';
import type { EventConsumption } from '../services/events.js';
import type { InvitationService } from '../services/invitations.js';
import type { MaintenanceService } from '../services/maintenance.js';
import type { MembershipService } from '../services/memberships.js';
import { createMemoryEmail } from '../testing/email.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { registerJobs } from './definition.js';
import { SEND_EMAIL_ATTEMPTS, sendEmailJob } from './email.js';
import { queueSpecs } from './index.js';

const reminder: EmailTemplate<{ when: string }> = {
  name: 'reminder',
  subject: ({ when }) => `Starts ${when}`,
  text: ({ when }) => `It starts ${when}.`,
  body: ({ when }) => markup`<p>It starts ${when}.</p>`,
};

async function setup() {
  const clock = new FixedClock('2026-02-01T10:00:00.000Z');
  const logger = new MemoryLogger();
  const parts = createMemoryEmail({
    clock,
    ids: new SequentialIds(),
    logger,
    queues: queueSpecs([sendEmailJob]),
  });
  await registerJobs(parts.jobs, [sendEmailJob], {
    email: parts.email,
    maintenance: {} as MaintenanceService,
    memberships: {} as MembershipService,
    invitations: {} as InvitationService,
    events: {} as EventConsumption,
  });
  const request: EmailRequest<{ when: string }> = {
    to: 'ada@example.com',
    template: reminder,
    data: { when: 'at noon' },
  };
  const queue = () =>
    parts.unitOfWork.run(async () => {
      const result = await parts.email.queue(request);
      return result.queued ? result.emailId : '';
    });
  return { ...parts, clock, logger, queue };
}

describe('sendEmailJob', () => {
  it('sends an email only after the unit that queued it commits, through the job', async () => {
    const { unitOfWork, email, jobs, sender, emails, queue } = await setup();
    await expect(
      unitOfWork.run(async () => {
        await email.queue({
          to: 'grace@example.com',
          template: reminder,
          data: { when: 'soon' },
        });
        expect(await jobs.drain()).toEqual({ completed: 0, retried: 0, failed: 0 });
        throw new Error('rule broken');
      }),
    ).rejects.toThrow('rule broken');
    expect(await jobs.drain()).toEqual({ completed: 0, retried: 0, failed: 0 });

    const emailId = await queue();
    expect(sender.sent).toEqual([]);
    expect(await jobs.drain()).toEqual({ completed: 1, retried: 0, failed: 0 });
    expect(sender.sent.map((sent) => [sent.to, sent.subject])).toEqual([
      ['ada@example.com', 'Starts at noon'],
    ]);
    expect((await emails.get(emailId))?.status).toBe('sent');
  });

  it('retries a failed send with backoff, then sends', async () => {
    const { jobs, sender, emails, clock, queue } = await setup();
    const emailId = await queue();
    sender.failWith(new Error('Resend could not be reached: fetch failed'));

    expect(await jobs.drain()).toEqual({ completed: 0, retried: 1, failed: 0 });
    expect((await emails.get(emailId))?.status).toBe('queued');
    clock.advance({ seconds: 30 });
    expect(await jobs.drain()).toEqual({ completed: 1, retried: 0, failed: 0 });
    expect(sender.sent).toHaveLength(1);
  });

  it('fails at once when the provider refuses the email', async () => {
    const { jobs, sender, emails, logger, queue } = await setup();
    const emailId = await queue();
    sender.failWith(new EmailRejected('Resend refused the email (422 validation_error)'));

    expect(await jobs.drain()).toEqual({ completed: 0, retried: 0, failed: 1 });
    expect(logger.find('job failed')?.fields).toMatchObject({
      job: 'email.send',
      attempt: 1,
      err: 'Resend refused the email (422 validation_error)',
    });
    expect((await emails.get(emailId))?.status).toBe('failed');
  });

  it('marks the email failed when the last attempt fails', async () => {
    const { jobs, sender, emails, clock, queue } = await setup();
    const emailId = await queue();
    const outage = Array.from(
      { length: SEND_EMAIL_ATTEMPTS },
      () => new Error('Resend could not take the email (503 unknown_error)'),
    );
    sender.failWith(...outage);

    for (let attempt = 1; attempt < SEND_EMAIL_ATTEMPTS; attempt += 1) {
      expect(await jobs.drain()).toEqual({ completed: 0, retried: 1, failed: 0 });
      expect((await emails.get(emailId))?.status).toBe('queued');
      clock.advance({ hours: 1 });
    }
    expect(await jobs.drain()).toEqual({ completed: 0, retried: 0, failed: 1 });
    expect(await emails.get(emailId)).toMatchObject({
      status: 'failed',
      error: 'Resend could not take the email (503 unknown_error)',
    });
    expect(sender.sent).toEqual([]);
  });

  it('fails a job whose payload names no email', async () => {
    const { jobs } = await setup();
    await jobs.enqueue('email.send', { emailId: 'nope' });
    expect(await jobs.drain()).toEqual({ completed: 0, retried: 0, failed: 1 });
    expect(jobs.jobs[0]?.lastError).toMatch(/malformed payload: emailId/);
  });
});
