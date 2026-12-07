import { z } from 'zod';
import {
  EmailRejected,
  type EmailSender,
  type OutgoingEmail,
  type SentEmail,
} from '../ports/email.js';

export const RESEND_API_URL = 'https://api.resend.com';

export interface ResendEmailSenderOptions {
  readonly apiKey: string;
  /** The From header, for example `Troupe <hello@example.com>` (a verified domain). */
  readonly from: string;
  /** Default `https://api.resend.com`; tests point it at a fake server. */
  readonly baseUrl?: string;
  /** How long one request may take. Default 10 seconds. */
  readonly timeoutMs?: number;
}

const SentSchema = z.object({ id: z.string().min(1) });
const ErrorSchema = z.object({ name: z.string().regex(/^[a-z_]{1,64}$/) });

/**
 * Sends email through Resend's HTTP API. The email id goes in the `Idempotency-Key` header, so a
 * retry after a lost response never sends the email twice (Resend remembers keys for 24 hours).
 *
 * Errors are told apart by status alone: 408, 409 (the same key is still being handled), 429 and
 * 5xx answers and network failures are worth retrying; any other refusal throws `EmailRejected`.
 * Error messages carry the status and Resend's error name, never its free text, which can quote
 * the address.
 */
export class ResendEmailSender implements EmailSender {
  readonly name = 'resend';
  readonly #apiKey: string;
  readonly #from: string;
  readonly #url: string;
  readonly #timeoutMs: number;

  constructor(options: ResendEmailSenderOptions) {
    this.#apiKey = options.apiKey;
    this.#from = options.from;
    this.#url = `${(options.baseUrl ?? RESEND_API_URL).replace(/\/+$/, '')}/emails`;
    this.#timeoutMs = options.timeoutMs ?? 10_000;
  }

  async send(email: OutgoingEmail): Promise<SentEmail> {
    let response: Response;
    try {
      response = await fetch(this.#url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.#apiKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': email.idempotencyKey,
        },
        body: JSON.stringify({
          from: this.#from,
          to: [email.to],
          subject: email.subject,
          text: email.text,
          html: email.html,
        }),
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (error) {
      throw new Error(`Resend could not be reached: ${describeFailure(error)}`, { cause: error });
    }

    const body: unknown = await response.json().catch(() => null);
    if (response.ok) {
      const sent = SentSchema.safeParse(body);
      if (!sent.success)
        throw new Error(`Resend answered ${response.status} without a message id.`);
      return { providerMessageId: sent.data.id };
    }
    const summary = `${response.status} ${ErrorSchema.safeParse(body).data?.name ?? 'unknown_error'}`;
    if (isRetryable(response.status)) {
      throw new Error(`Resend could not take the email (${summary})`);
    }
    throw new EmailRejected(`Resend refused the email (${summary})`);
  }
}

function isRetryable(status: number): boolean {
  return status === 408 || status === 409 || status === 429 || status >= 500;
}

function describeFailure(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return error.cause instanceof Error ? `${error.message} (${error.cause.message})` : error.message;
}
