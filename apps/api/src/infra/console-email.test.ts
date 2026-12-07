import { describe, expect, it } from 'vitest';
import { MemoryLogger } from '../testing/memory-logger.js';
import { ConsoleEmailSender } from './console-email.js';

describe('ConsoleEmailSender', () => {
  it('writes the email to the log and reports a message id', async () => {
    const logger = new MemoryLogger();
    const sender = new ConsoleEmailSender(logger);
    const sent = await sender.send({
      to: 'ada@example.com',
      subject: 'You are invited',
      text: 'Join the project.',
      html: '<p>Join the project.</p>',
      idempotencyKey: 'email-1',
    });
    expect(sender.name).toBe('console');
    expect(sent).toEqual({ providerMessageId: 'console-email-1' });
    expect(logger.find('email written to the log (no RESEND_API_KEY)')?.fields).toEqual({
      emailTo: 'ada@example.com',
      subject: 'You are invited',
      text: 'Join the project.',
    });
  });
});
