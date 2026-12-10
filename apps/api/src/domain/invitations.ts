import { normalizeEmailAddress } from './email.js';
import { Conflict, Gone, InvalidState, Validation } from './errors.js';
import { checkHandle } from './profiles.js';

/**
 * Invitations (#15): how creators join a project. Owners send them; members suggest them, and an
 * owner's approval sends a suggestion. The invitee always approves before joining.
 */
export const INVITATION_STATUSES = [
  'suggested',
  'pending',
  'accepted',
  'declined',
  'revoked',
  'expired',
] as const;
export type InvitationStatus = (typeof INVITATION_STATUSES)[number];

/** Statuses an invitation can still leave. Open invitations count toward the project's limit. */
export const OPEN_INVITATION_STATUSES = [
  'suggested',
  'pending',
] as const satisfies readonly InvitationStatus[];

/** How long a sent invitation (or a suggestion awaiting approval) stays open. */
export const INVITATION_TTL_MS = 14 * 24 * 60 * 60_000;

/**
 * How long a closed invitation is kept after its last change, its invitee's address with it
 * (#58).
 */
export const CLOSED_INVITATION_RETENTION_MS = 90 * 24 * 60 * 60_000;
/** Open invitations a project may have at once. */
export const MAX_OPEN_INVITATIONS = 20;
/** Members a project may have, joining members (#94) included. */
export const MAX_MEMBERS = 20;

/** A project with `MAX_MEMBERS` in it: nobody else joins, by invitation or application. */
export function projectFull(): Conflict {
  return new Conflict('project_full', `A project can have ${MAX_MEMBERS} members.`);
}

export interface Invitation {
  readonly id: string;
  readonly projectId: string;
  /** The invited user: invited by handle, or an email invitation once claimed. */
  readonly inviteeUserId: string | null;
  /** The address an email invitation went to, in lowercase. */
  readonly inviteeEmail: string | null;
  readonly invitedBy: string;
  /** The owner who sent it: the inviter, or the owner who approved a member's suggestion. */
  readonly approvedBy: string | null;
  readonly status: InvitationStatus;
  /** SHA-256 of the email link's token, for an email invitation that was sent. */
  readonly tokenHash: string | null;
  readonly expiresAt: Date;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  /** When the invitee accepted or declined. */
  readonly respondedAt: Date | null;
}

/** Who is invited: an existing creator by handle, or anyone by email address. */
export type Invitee =
  | { readonly kind: 'handle'; readonly handle: string }
  | { readonly kind: 'email'; readonly email: string };

function invalid(path: string, code: string, message: string): Validation {
  return new Validation('invitation_invalid', message, [{ path, code, message }]);
}

/**
 * Reads who is invited from exactly one of a handle or an email address.
 *
 * @throws Validation `invitation_invalid`
 */
export function parseInvitee(input: {
  readonly handle?: string;
  readonly email?: string;
}): Invitee {
  if ((input.handle === undefined) === (input.email === undefined)) {
    throw invalid('handle', 'invitee_missing', 'Invite by a handle or by an email address.');
  }
  if (input.handle !== undefined) {
    const checked = checkHandle(input.handle);
    if (!checked.ok) throw invalid('handle', 'handle_invalid', checked.message);
    return { kind: 'handle', handle: checked.handle };
  }
  try {
    // Stored and compared as users' addresses are: trimmed and in lowercase.
    return { kind: 'email', email: normalizeEmailAddress(input.email ?? '') };
  } catch (error) {
    if (!(error instanceof Validation)) throw error;
    throw invalid('email', 'email_invalid', 'Enter an email address such as ada@example.com.');
  }
}

export function isOpen(status: InvitationStatus): boolean {
  return (OPEN_INVITATION_STATUSES as readonly InvitationStatus[]).includes(status);
}

/** Whether the invitation has run out: open, but past its expiry. */
export function hasLapsed(invitation: Invitation, now: Date): boolean {
  return isOpen(invitation.status) && invitation.expiresAt.getTime() <= now.getTime();
}

export function expiryFrom(now: Date): Date {
  return new Date(now.getTime() + INVITATION_TTL_MS);
}

const TRANSITIONS: Readonly<Record<InvitationStatus, readonly InvitationStatus[]>> = {
  suggested: ['pending', 'revoked', 'expired'],
  pending: ['accepted', 'declined', 'revoked', 'expired'],
  accepted: [],
  declined: [],
  revoked: [],
  expired: [],
};

export function canTransition(from: InvitationStatus, to: InvitationStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

const CLOSED_MESSAGES: Readonly<Record<InvitationStatus, string>> = {
  suggested: 'This invitation has not been sent yet.',
  pending: 'This invitation is still waiting for an answer.',
  accepted: 'This invitation was already accepted.',
  declined: 'This invitation was declined.',
  revoked: 'This invitation was withdrawn.',
  expired: 'This invitation has expired. Ask for a new one.',
};

/**
 * Checks that the invitation may move to `to` now.
 *
 * @throws Gone `invitation_expired` once it has lapsed or expired
 * @throws InvalidState `invitation_<status>` (for example `invitation_revoked`) otherwise
 */
export function assertTransition(invitation: Invitation, to: InvitationStatus, now: Date): void {
  if (invitation.status === 'expired' || hasLapsed(invitation, now)) {
    throw new Gone('invitation_expired', CLOSED_MESSAGES.expired);
  }
  if (!canTransition(invitation.status, to)) {
    throw new InvalidState(`invitation_${invitation.status}`, CLOSED_MESSAGES[invitation.status], {
      details: { status: invitation.status },
    });
  }
}

/** An address shown to whoever holds an invitation link: `a…@example.com`. */
export function emailHint(email: string): string {
  const at = email.lastIndexOf('@');
  return `${email.slice(0, Math.min(1, at))}…${email.slice(at)}`;
}
