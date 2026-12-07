import type { EmailSender, OutgoingEmail, SentEmail } from '../ports/email.js';
import type { Logger } from '../ports/logger.js';

/**
 * Writes each email to the log instead of sending it: the sender without a Resend key, which
 * config allows outside production only. `GET /api/dev/mailbox` shows the emails in full.
 */
export class ConsoleEmailSender implements EmailSender {
  readonly name = 'console';
  readonly #logger: Logger;

  constructor(logger: Logger) {
    this.#logger = logger;
  }

  send(email: OutgoingEmail): Promise<SentEmail> {
    this.#logger.info(
      { emailTo: email.to, subject: email.subject, text: email.text },
      'email written to the log (no RESEND_API_KEY)',
    );
    return Promise.resolve({ providerMessageId: `console-${email.idempotencyKey}` });
  }
}
