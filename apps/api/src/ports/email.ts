/** One email, rendered and addressed, as a provider sends it. */
export interface OutgoingEmail {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
  /**
   * The same for every attempt at this email, so a provider that already accepted it does not
   * send it again (the email's id).
   */
  readonly idempotencyKey: string;
}

export interface SentEmail {
  /** The provider's id for the message, for support and bounce matching. */
  readonly providerMessageId: string;
}

/**
 * The provider refused the email for good (an invalid address, an unverified sender): sending it
 * again cannot succeed. Any other error is worth retrying.
 */
export class EmailRejected extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'EmailRejected';
  }
}

/**
 * Sends email. The console version writes emails to the log (development and tests); the Resend
 * version sends them. Only the send-email job calls it, never a request or a unit of work.
 */
export interface EmailSender {
  /** For logs, for example `resend`. */
  readonly name: string;
  send(email: OutgoingEmail): Promise<SentEmail>;
}
