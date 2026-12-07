import { describe, expect, it } from 'vitest';
import { markup } from '../../services/email/templates.js';
import { createMemoryEmail } from '../../testing/email.js';
import { FixedClock } from '../../testing/fixed-clock.js';
import { createTestApp } from '../../testing/http.js';
import { MemoryLogger } from '../../testing/memory-logger.js';
import { SequentialIds } from '../../testing/sequential-ids.js';

const note = {
  name: 'note',
  subject: ({ n }: { n: number }) => `Note ${n}`,
  text: ({ n }: { n: number }) => `Note number ${n}.`,
  body: ({ n }: { n: number }) => markup`<p>Note number ${n}.</p>`,
};

function setup(devRoutes = true) {
  const clock = new FixedClock('2026-02-01T10:00:00.000Z');
  const parts = createMemoryEmail({ clock, ids: new SequentialIds(), logger: new MemoryLogger() });
  const { app } = createTestApp({ email: parts.email, settings: { devRoutes } });
  const queue = (n: number) =>
    parts.unitOfWork.run(() =>
      parts.email.queue({ to: 'ada@example.com', template: note, data: { n } }),
    );
  return { ...parts, app, clock, queue };
}

describe('development mailbox routes', () => {
  it('lists captured emails, newest first, with their content', async () => {
    const { app, clock, queue, email } = setup();
    const first = await queue(1);
    clock.advance({ seconds: 1 });
    await queue(2);
    if (first.queued) await email.deliver(first.emailId, { lastAttempt: false });

    const response = await app.request('/api/dev/mailbox');
    expect(response.status).toBe(200);
    const { emails } = (await response.json()) as { emails: Record<string, unknown>[] };
    expect(emails.map((email) => email.subject)).toEqual(['Note 2', 'Note 1']);
    expect(emails[1]).toEqual({
      id: expect.any(String) as string,
      template: 'note',
      source: 'app',
      status: 'sent',
      to: 'ada@example.com',
      subject: 'Note 1',
      text: 'Note number 1.\n\n-- \nTroupe\n',
      html: expect.stringContaining('<p>Note number 1.</p>') as string,
      provider: 'recording',
      providerMessageId: 'message-1',
      error: null,
      createdAt: '2026-02-01T10:00:00.000Z',
      finishedAt: '2026-02-01T10:00:01.000Z',
    });
  });

  it('empties the mailbox', async () => {
    const { app, queue } = setup();
    await queue(1);
    const response = await app.request('/api/dev/mailbox', { method: 'DELETE' });
    expect(response.status).toBe(204);
    const after = await app.request('/api/dev/mailbox');
    expect(await after.json()).toEqual({ emails: [] });
  });

  it('does not exist when development routes are off, as in production', async () => {
    const { app, queue } = setup(false);
    await queue(1);
    expect((await app.request('/api/dev/mailbox')).status).toBe(404);
    expect((await app.request('/api/dev/mailbox', { method: 'DELETE' })).status).toBe(404);
  });
});
