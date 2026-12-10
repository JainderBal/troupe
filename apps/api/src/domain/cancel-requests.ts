import { InvalidState, NotFound, Validation } from './errors.js';
import { cleanText, textLength } from './text.js';
import { addDays } from './timezones.js';

/**
 * Cancelling a funded project (#99). Backers' money is never spent, so a team that won't ship
 * gives it back, but only all together: an owner asks, with a reason, and everyone who works in
 * the project approves or declines it, by hand in the web app. One decline ends the request; the
 * last approval cancels the project, and its backers are refunded, less Stripe's fee. A request
 * asks the team as it is, so it lapses when someone joins or leaves the work, or when the project
 * ends another way.
 */
export const CANCEL_REQUEST_STATUSES = [
  'open',
  'approved',
  'declined',
  'withdrawn',
  'lapsed',
] as const;
export type CancelRequestStatus = (typeof CANCEL_REQUEST_STATUSES)[number];

/** Why an open request lapsed: the team it asked changed, or the project ended without it. */
export const LAPSE_REASONS = [
  'member_joined',
  'member_left',
  'project_completed',
  'project_cancelled',
] as const;
export type LapseReason = (typeof LAPSE_REASONS)[number];

export const MAX_CANCEL_REASON_LENGTH = 2_000;

/** One member's approval, given by hand. */
export interface CancelApproval {
  readonly userId: string;
  readonly at: Date;
}

export interface CancelRequest {
  readonly id: string;
  readonly projectId: string;
  /** The owner who asked. */
  readonly requestedBy: string;
  /** Why, as they wrote it: what every member reads before deciding. */
  readonly reason: string;
  readonly status: CancelRequestStatus;
  /** Who approved, in order: the owner who asked first. */
  readonly approvals: readonly CancelApproval[];
  /**
   * Who ended it: the last to approve, the member who declined, or the owner who withdrew it;
   * null while it is open, and when it lapsed.
   */
  readonly decidedBy: string | null;
  /** When it stopped being open. */
  readonly decidedAt: Date | null;
  readonly lapseReason: LapseReason | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly version: number;
}

export function cancelRequestNotFound(): NotFound {
  return new NotFound('cancel_request_not_found', 'Nobody has asked to cancel this project.');
}

function requestClosed(): InvalidState {
  return new InvalidState('cancel_request_closed', 'This cancel request is no longer open.');
}

/**
 * The reason an owner gives, cleaned.
 *
 * @throws Validation `cancel_request_invalid`: `reason_empty` or `reason_too_long`
 */
export function checkCancelReason(reason: string): string {
  const text = cleanText(reason);
  const invalid = (code: string, message: string) =>
    new Validation('cancel_request_invalid', message, [{ path: 'reason', code, message }]);
  if (text.length === 0) {
    throw invalid('reason_empty', 'Say why the project should be cancelled.');
  }
  if (textLength(text) > MAX_CANCEL_REASON_LENGTH) {
    throw invalid(
      'reason_too_long',
      `A reason has at most ${MAX_CANCEL_REASON_LENGTH} characters.`,
    );
  }
  return text;
}

/** A new request, open, and approved by the owner who asks. */
export function newCancelRequest(input: {
  readonly id: string;
  readonly projectId: string;
  readonly requestedBy: string;
  readonly reason: string;
  readonly now: Date;
}): CancelRequest {
  return {
    id: input.id,
    projectId: input.projectId,
    requestedBy: input.requestedBy,
    reason: checkCancelReason(input.reason),
    status: 'open',
    approvals: [{ userId: input.requestedBy, at: input.now }],
    decidedBy: null,
    decidedAt: null,
    lapseReason: null,
    createdAt: input.now,
    updatedAt: input.now,
    version: 1,
  };
}

function changed(request: CancelRequest, at: Date): CancelRequest {
  return { ...request, updatedAt: at, version: request.version + 1 };
}

function assertOpen(request: CancelRequest): void {
  if (request.status !== 'open') throw requestClosed();
}

/** Whether `userId` approved the request. */
export function hasApproved(request: Pick<CancelRequest, 'approvals'>, userId: string): boolean {
  return request.approvals.some((approval) => approval.userId === userId);
}

/**
 * The request with `userId`'s approval; null when they approved it already.
 *
 * @throws InvalidState `cancel_request_closed` once it isn't open
 */
export function withApproval(
  request: CancelRequest,
  userId: string,
  at: Date,
): CancelRequest | null {
  assertOpen(request);
  if (hasApproved(request, userId)) return null;
  return { ...changed(request, at), approvals: [...request.approvals, { userId, at }] };
}

/** Whether everyone who works in the project now, `working`, has approved. */
export function unanimous(
  request: Pick<CancelRequest, 'approvals'>,
  working: readonly string[],
): boolean {
  return working.every((userId) => hasApproved(request, userId));
}

/** Who still has to approve: everyone working in the project who hasn't, in their order. */
export function awaiting(
  request: Pick<CancelRequest, 'approvals'>,
  working: readonly string[],
): string[] {
  return working.filter((userId) => !hasApproved(request, userId));
}

function ended(
  request: CancelRequest,
  status: Exclude<CancelRequestStatus, 'open'>,
  by: string | null,
  at: Date,
): CancelRequest {
  assertOpen(request);
  return { ...changed(request, at), status, decidedBy: by, decidedAt: at };
}

/** The request, approved by everyone: its last approval, by `by`, cancels the project. */
export function approvedRequest(request: CancelRequest, by: string, at: Date): CancelRequest {
  return ended(request, 'approved', by, at);
}

/**
 * The request, declined by a member: one decline ends it.
 *
 * @throws InvalidState `cancel_request_closed` once it isn't open
 */
export function declinedRequest(request: CancelRequest, by: string, at: Date): CancelRequest {
  return ended(request, 'declined', by, at);
}

/**
 * The request, withdrawn by the owner who made it.
 *
 * @throws InvalidState `cancel_request_closed` once it isn't open
 */
export function withdrawnRequest(request: CancelRequest, at: Date): CancelRequest {
  return ended(request, 'withdrawn', request.requestedBy, at);
}

/** The open request, lapsed: the team changed, or the project ended another way. */
export function lapsedRequest(
  request: CancelRequest,
  reason: LapseReason,
  at: Date,
): CancelRequest {
  return { ...ended(request, 'lapsed', null, at), lapseReason: reason };
}

/**
 * The 90-day rule (#99): a funded project that hasn't shipped 90 days after the release date of
 * the agreement in force is cancelled without a vote, and its backers refunded, so their money
 * never sits in Troupe's account for good. Its members are warned 30 and 7 days before; Troupe
 * cancels it no sooner than a week after the last warning, so a warning always comes first.
 * Agreeing another release date moves the date.
 */
export const SHIP_BY_DAYS = 90;
/** How many days before the date members are warned, the furthest first. */
export const SHIP_BY_WARNINGS = [30, 7] as const;
export type ShipByWarning = (typeof SHIP_BY_WARNINGS)[number];

/** The date a funded project ships by: 90 days after its release date (both `YYYY-MM-DD`). */
export function shipByDate(releaseDate: string): string {
  return addDays(releaseDate, SHIP_BY_DAYS);
}

/** Days from `today` to `day` (both `YYYY-MM-DD`): negative once it has passed. */
export function daysUntil(today: string, day: string): number {
  return Math.round(
    (Date.parse(`${day}T00:00:00.000Z`) - Date.parse(`${today}T00:00:00.000Z`)) / 86_400_000,
  );
}

/**
 * The warning due `today` for the date `shipBy`, if any: the nearest of 30 and 7 days before it
 * that has come, unless it was sent. Only the nearest is sent, so a late start skips the 30.
 */
export function shipByWarningDue(
  today: string,
  shipBy: string,
  sent: ReadonlySet<ShipByWarning>,
): ShipByWarning | null {
  const left = daysUntil(today, shipBy);
  const nearest = SHIP_BY_WARNINGS.filter((days) => left <= days).at(-1);
  return nearest === undefined || sent.has(nearest) ? null : nearest;
}

/** The last warning, which comes at least this many days before Troupe cancels. */
export const LAST_WARNING: ShipByWarning = SHIP_BY_WARNINGS[SHIP_BY_WARNINGS.length - 1]!;

/**
 * The day Troupe cancels the project, as a warning sent on `sentOn` says: the date `shipBy`, or,
 * when the last warning came late, a week after it.
 */
export function shipByCancelOn(shipBy: string, warning: ShipByWarning, sentOn: string): string {
  if (warning !== LAST_WARNING) return shipBy;
  const weekAfter = addDays(sentOn, LAST_WARNING);
  return weekAfter > shipBy ? weekAfter : shipBy;
}

/**
 * Whether Troupe cancels the project `today`: the last warning went out on `warnedOn`, and the
 * day it named has come. Never without that warning.
 */
export function shipByCancelDue(today: string, shipBy: string, warnedOn: string | null): boolean {
  if (warnedOn === null) return false;
  return daysUntil(today, shipByCancelOn(shipBy, LAST_WARNING, warnedOn)) <= 0;
}
