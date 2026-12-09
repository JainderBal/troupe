import { Unauthenticated, Validation } from './errors.js';

/**
 * Realtime (#23): the web app follows a project, or its user's own events, over server-sent
 * events. `EventSource` cannot send an Authorization header, so a signed-in request first asks for
 * a ticket, and the stream URL carries it.
 */

/** How long a ticket can be redeemed: long enough to open a stream right after asking. */
export const TICKET_TTL_MS = 30_000;

/**
 * How often an idle stream says it is still there, with where it is. The stream also catches up
 * then, in case a wake-up was lost, and checks again that its viewer may still follow it.
 */
export const HEARTBEAT_MS = 25_000;

/**
 * How long a stream stays open. It then ends as `expired`, and the client opens another with a
 * new ticket, from where it was: a ticket proves a session at the time, so this bounds how long a
 * session that has since ended keeps a stream, and spreads streams over instances again.
 */
export const STREAM_MAX_AGE_MS = 15 * 60_000;

/** A single-use ticket to open one stream. Only its hash is kept, like other bearer secrets. */
export interface StreamTicket {
  readonly hash: string;
  readonly userId: string;
  readonly createdAt: Date;
  readonly expiresAt: Date;
}

/** A ticket that does not exist, was used, or expired: the client asks for a new one. */
export function ticketInvalid(): Unauthenticated {
  return new Unauthenticated(
    'ticket_invalid',
    'This stream ticket is not valid: it was used, or it expired. Ask for a new one.',
  );
}

/**
 * The stream number a client resumes after (`Last-Event-ID`, or `lastEventId`), or null when it
 * sends none and starts from now.
 *
 * @throws Validation `invalid_last_event_id` for anything but a whole number
 */
export function parseStreamPosition(value: string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const position = /^\d{1,16}$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(position)) {
    throw new Validation('invalid_last_event_id', 'The last event id is not valid.', [
      { path: 'lastEventId', message: 'Send back the id of the last event you received.' },
    ]);
  }
  return position;
}

/**
 * Where a stream starts for a client. `reset` means the client cannot catch up from where it
 * was, so it reloads what it shows before following the stream from its head: the events it
 * missed were deleted after their retention, or it names a number the stream never reached.
 */
export interface StreamStart {
  readonly position: number;
  readonly reset: boolean;
}

/**
 * Starts a stream for a client that resumes after `requested` (null: from now), given the
 * stream's last number and the first number still kept after `requested`. Numbers have no gaps,
 * so a first kept number past `requested + 1` means events were deleted.
 */
export function streamStart(
  requested: number | null,
  head: number,
  firstAfter: number | null,
): StreamStart {
  if (requested === null) return { position: head, reset: false };
  if (requested > head) return { position: head, reset: true };
  if (requested === head || firstAfter === requested + 1) {
    return { position: requested, reset: false };
  }
  return { position: head, reset: true };
}

/**
 * Event types after which a project stream checks again that its viewer is a member, and in what
 * role: someone who left stops at once, an owner's own events follow their role, and someone
 * whom an agreement makes a member (#94) sees the work from then on.
 */
export const MEMBERSHIP_EVENT_TYPES: ReadonlySet<string> = new Set([
  'member.joined',
  'member.left',
  'member.role_changed',
  'project.deleted',
]);

/**
 * Why the server ended a stream: its viewer left the project (or it was deleted), it reached its
 * age, or the instance is shutting down. After `expired` or `shutdown` the client reconnects.
 */
export const STREAM_END_REASONS = ['access_ended', 'expired', 'shutdown'] as const;
export type StreamEndReason = (typeof STREAM_END_REASONS)[number];
