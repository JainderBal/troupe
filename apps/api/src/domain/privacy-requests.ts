import { NotFound } from './errors.js';

/**
 * Requests from people with no account (#58): backers, buyers and people invited by address. They
 * give their email and ask for an export or an erasure of what Troupe keeps under it. Troupe emails
 * a link that confirms the request, so only someone who reads that mailbox can see or erase it,
 * and answers the same whether or not it keeps anything under the address.
 */
export const PRIVACY_REQUEST_KINDS = ['export', 'erase'] as const;
export type PrivacyRequestKind = (typeof PRIVACY_REQUEST_KINDS)[number];

export const PRIVACY_REQUEST_STATUSES = ['pending', 'done'] as const;
export type PrivacyRequestStatus = (typeof PRIVACY_REQUEST_STATUSES)[number];

export interface PrivacyRequest {
  readonly id: string;
  readonly kind: PrivacyRequestKind;
  /** Trimmed and in lowercase; null once the request is done, so the record keeps no address. */
  readonly email: string | null;
  /** The SHA-256 of the token in the emailed link. */
  readonly tokenHash: string;
  readonly status: PrivacyRequestStatus;
  readonly createdAt: Date;
  /** The link confirms the request until then. */
  readonly expiresAt: Date;
  readonly doneAt: Date | null;
}

/** How long the emailed link confirms a request. */
export const PRIVACY_REQUEST_TTL_MS = 24 * 60 * 60_000;

/** How long a done request is kept, without its address, as the record that it ran. */
export const DONE_PRIVACY_REQUEST_RETENTION_MS = 30 * 24 * 60 * 60_000;

const PRIVACY_TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** Whether a value has the shape of a link's token: 32 random bytes, base64url. */
export function isPrivacyToken(value: string): boolean {
  return PRIVACY_TOKEN.test(value);
}

export function pendingPrivacyRequest(
  id: string,
  kind: PrivacyRequestKind,
  email: string,
  tokenHash: string,
  at: Date,
): PrivacyRequest {
  return {
    id,
    kind,
    email,
    tokenHash,
    status: 'pending',
    createdAt: at,
    expiresAt: new Date(at.getTime() + PRIVACY_REQUEST_TTL_MS),
    doneAt: null,
  };
}

/** The request once it ran: done, its address forgotten. */
export function doneRequest(request: PrivacyRequest, at: Date): PrivacyRequest {
  return { ...request, status: 'done', email: null, doneAt: at };
}

/** Whether the link still confirms the request: pending, and not yet expired. */
export function confirmable(request: PrivacyRequest, now: Date): boolean {
  return request.status === 'pending' && now.getTime() < request.expiresAt.getTime();
}

/** One answer for every link that confirms nothing: unknown, used or expired. */
export function privacyRequestNotFound(): NotFound {
  return new NotFound(
    'privacy_request_not_found',
    'This link has expired or was already used. Ask again for a new one.',
  );
}
