import { Validation } from './errors.js';

/**
 * Who caused an email: something a signed-in user did (`app`), or an anonymous visitor on a
 * public page (`public_form`: an RSVP, a lead signup). Public-form emails are throttled per
 * recipient, so a form cannot be used to flood someone's inbox.
 */
export const EMAIL_SOURCES = ['app', 'public_form'] as const;
export type EmailSource = (typeof EMAIL_SOURCES)[number];

/** `queued` until the send job finishes it as `sent`, `skipped` or `failed`. */
export const EMAIL_STATUSES = ['queued', 'sent', 'skipped', 'failed'] as const;
export type EmailStatus = (typeof EMAIL_STATUSES)[number];

/** Why an address gets no more email. */
export const SUPPRESSION_REASONS = ['unsubscribed', 'bounced', 'complained'] as const;
export type SuppressionReason = (typeof SUPPRESSION_REASONS)[number];

/** The longest address SMTP allows. */
const MAX_ADDRESS_LENGTH = 254;
const ADDRESS_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@.]+$/;

/**
 * The form an address is compared in (suppression list, throttle): trimmed and lowercased.
 * Email is still sent to the address as it was given.
 *
 * @throws Validation when it is not an email address.
 */
export function normalizeEmailAddress(address: string): string {
  const normalized = address.trim().toLowerCase();
  if (normalized.length > MAX_ADDRESS_LENGTH || !ADDRESS_PATTERN.test(normalized)) {
    throw new Validation('invalid_email_address', 'That is not an email address.', [
      { path: 'email', message: 'Enter an email address, like name@example.com.' },
    ]);
  }
  return normalized;
}
