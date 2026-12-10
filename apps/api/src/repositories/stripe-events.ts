import type { StripeEventStatus } from '../domain/stripe-events.js';
import type { Backlog } from '../domain/system-status.js';
import type { PaymentEndpoint } from '../ports/payments.js';

/** A Stripe event as Troupe keeps it, from its first delivery until it is purged (#36). */
export interface StoredStripeEvent {
  /** Stripe's id, `evt_…`: one row per event, however often Stripe delivers it. */
  readonly id: string;
  /** Where it came in: the platform's endpoint, or Connect's. */
  readonly endpoint: PaymentEndpoint;
  /** Such as `checkout.session.completed`. */
  readonly type: string;
  /** The connected account it happened on, for a Connect event; null on the platform. */
  readonly account: string | null;
  /** The whole event as Stripe sent it, for handlers to read and for replays. */
  readonly payload: Readonly<Record<string, unknown>>;
  /** When Stripe created it. */
  readonly createdAt: Date;
  /** When its first delivery arrived. */
  readonly receivedAt: Date;
  readonly status: StripeEventStatus;
  /** Attempts at running its handlers so far, replays included. */
  readonly attempts: number;
  /** Why the latest failed attempt failed. A later success keeps it, as history. */
  readonly lastError: string | null;
  /** When it was last processed or ignored. */
  readonly processedAt: Date | null;
}

export type NewStripeEvent = Omit<
  StoredStripeEvent,
  'status' | 'attempts' | 'lastError' | 'processedAt'
>;

/** How an attempt at an event's handlers ended. */
export type StripeEventAttempt =
  | { readonly status: 'processed' | 'ignored'; readonly at: Date }
  /** `final` when no attempt follows: the event is then `failed`, and `pending` otherwise. */
  | { readonly status: 'failed'; readonly error: string; readonly final: boolean };

/**
 * Every Stripe event received, so its handlers run after the unit that stored it commits, as often
 * as they need to succeed. Only an event's first delivery is stored.
 */
export interface StripeEventRepository {
  /**
   * Stores an event, pending. Inside a unit only: it exists only if the unit commits. Returns
   * false, changing nothing, when the event is stored already.
   */
  insert(event: NewStripeEvent): Promise<boolean>;
  get(id: string): Promise<StoredStripeEvent | null>;
  /** Counts an attempt, and records how it ended. */
  recordAttempt(id: string, attempt: StripeEventAttempt): Promise<void>;
  /** Deletes the events last processed or ignored before `before`, and returns how many. */
  purgeFinishedBefore(before: Date): Promise<number>;
  /**
   * For the ops status (#59): the events still pending, by when they arrived, and how many failed
   * for good.
   */
  backlog(): Promise<{ readonly pending: Backlog; readonly failed: number }>;
}
