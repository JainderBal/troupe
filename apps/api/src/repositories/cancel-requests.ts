import type { CancelRequest, ShipByWarning } from '../domain/cancel-requests.js';
import { Conflict } from '../domain/errors.js';

/** Requests to cancel a funded project (#99), with their approvals. */
export interface CancelRequestRepository {
  /**
   * Keeps a new request with its approvals. Only in a unit of work.
   *
   * @throws Conflict `cancel_request_open` while the project has one open
   */
  insert(request: CancelRequest): Promise<void>;
  /**
   * Saves a request's status, and the approvals it gained: an approval is never taken back. Only
   * in a unit of work.
   */
  update(request: CancelRequest): Promise<void>;
  /** The project's request; null when it has none by that id. With `forUpdate`, locks it. */
  get(
    projectId: string,
    requestId: string,
    options?: { readonly forUpdate?: boolean },
  ): Promise<CancelRequest | null>;
  /** The project's open request; null when none is. With `forUpdate`, locks it. */
  open(
    projectId: string,
    options?: { readonly forUpdate?: boolean },
  ): Promise<CancelRequest | null>;
  /** The project's newest request, open or not; null before anyone asked. */
  latest(projectId: string): Promise<CancelRequest | null>;
}

export function cancelRequestOpen(): Conflict {
  return new Conflict(
    'cancel_request_open',
    'Someone already asked to cancel this project: decide on that request first.',
  );
}

/** A warning sent before the 90-day rule cancels a project (#99). */
export interface SentWarning {
  readonly days: ShipByWarning;
  /** The project's own date when it went out (`YYYY-MM-DD`). */
  readonly sentOn: string;
}

/** The warnings the 90-day rule sent (#99), once each per project, date and days before it. */
export interface ShipByWarningRepository {
  /**
   * Keeps that the warning `days` before `shipBy` went out on the project's date `sentOn`; false
   * when it had gone out already. Only in a unit of work.
   */
  record(projectId: string, shipBy: string, warning: SentWarning, at: Date): Promise<boolean>;
  /** The warnings sent for the project's date `shipBy`, the furthest before it first. */
  sent(projectId: string, shipBy: string): Promise<SentWarning[]>;
}
