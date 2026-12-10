import type { Currency } from '../domain/money.js';
import type { Backlog } from '../domain/system-status.js';
import type { TimePosition } from '../domain/pagination.js';
import type {
  Payout,
  PayoutStatus,
  PayoutUnwind,
  Transfer,
  TransferReversal,
} from '../domain/payouts.js';

/** A page of a project's payouts, or of a person's transfers: newest first, after `before`. */
export interface PayoutPageQuery {
  readonly before: TimePosition | null;
  readonly limit: number;
}

/** Payouts (#40), with who approved each version of their statements. */
export interface PayoutRepository {
  /** Only in a unit of work. */
  insert(payout: Payout): Promise<void>;
  /**
   * Saves a payout, and the approvals of its statement's current version that aren't kept yet.
   * Approvals of earlier versions stay, as the record of who approved what. Only in a unit of work.
   */
  update(payout: Payout): Promise<void>;
  /** The project's payout, with its current version's approvals. With `forUpdate`, locks it. */
  get(
    projectId: string,
    payoutId: string,
    options?: { readonly forUpdate?: boolean },
  ): Promise<Payout | null>;
  /** The project's payouts, newest first, up to `limit + 1`. */
  list(projectId: string, query: PayoutPageQuery): Promise<Payout[]>;
  /** The project's payout in `currency` that waits for approval, if any. */
  open(
    projectId: string,
    currency: Currency,
    options?: { readonly forUpdate?: boolean },
  ): Promise<Payout | null>;
  /** The project's payouts in `currency` whose statements paid money out, oldest first. */
  paidOut(projectId: string, currency: Currency): Promise<Payout[]>;
  /** How many payouts the project has had: the next is numbered one more. */
  count(projectId: string): Promise<number>;
  /** Payouts in one of `statuses`, across projects, oldest first: up to `limit`. */
  withStatus(statuses: readonly PayoutStatus[], limit: number): Promise<Payout[]>;
  /** For the ops status (#59): the payouts proposed and not yet decided, by when proposed. */
  awaitingApproval(): Promise<Backlog>;
}

/** Transfers to members' payout accounts (#40). */
export interface TransferRepository {
  /** Only in a unit of work. */
  insert(transfers: readonly Transfer[]): Promise<void>;
  /** Only in a unit of work. */
  update(transfer: Transfer): Promise<void>;
  /** With `forUpdate`, locks it. */
  get(transferId: string, options?: { readonly forUpdate?: boolean }): Promise<Transfer | null>;
  /** A payout's transfers, oldest first. With `forUpdate`, locks them. */
  ofPayout(payoutId: string, options?: { readonly forUpdate?: boolean }): Promise<Transfer[]>;
  byStripeId(stripeTransferId: string): Promise<Transfer | null>;
  /** The project's transfers whose money hasn't left Troupe yet, oldest first. */
  unsent(projectId: string): Promise<Transfer[]>;
  /** The person's held transfers, across projects, oldest first. */
  heldFor(userId: string): Promise<Transfer[]>;
  /**
   * Held transfers made at `createdBefore` or earlier whose members haven't been reminded yet,
   * across projects, oldest first: up to `limit`.
   */
  heldSince(createdBefore: Date, limit: number): Promise<Transfer[]>;
  /** The person's transfers, across projects, newest first, up to `limit + 1`. */
  ofUser(userId: string, query: PayoutPageQuery): Promise<Transfer[]>;
  /** The projects whose payouts made the person a transfer, whatever became of it (#41). */
  projectsOf(userId: string): Promise<string[]>;
  /**
   * For the ops status (#59): the transfers held for a payout account, by when they were made, and
   * how many failed.
   */
  stuck(): Promise<{ readonly held: Backlog; readonly failed: number }>;
  /**
   * For the daily money check (#59): the transfers sent at `since` or later, whatever became of
   * them since, the first sent first: up to `limit`.
   */
  sentSince(since: Date, limit: number): Promise<Transfer[]>;
}

/** What refunds after a payout took back of it (#40): unwinds, and each member's reversal. */
export interface PayoutUnwindRepository {
  /** Keeps an unwind with its reversals. Only in a unit of work. */
  insert(unwind: PayoutUnwind, reversals: readonly TransferReversal[]): Promise<void>;
  /** The project's unwinds in `currency`, oldest first. */
  ofProject(projectId: string, currency: Currency): Promise<PayoutUnwind[]>;
  /** With `forUpdate`, locks it. */
  reversal(
    reversalId: string,
    options?: { readonly forUpdate?: boolean },
  ): Promise<TransferReversal | null>;
  /** Only in a unit of work. */
  updateReversal(reversal: TransferReversal): Promise<void>;
  /** The project's reversals in `currency`, oldest first. */
  reversalsOf(projectId: string, currency: Currency): Promise<TransferReversal[]>;
  /** Reversals not taken yet, across projects, oldest first: up to `limit`. */
  pending(limit: number): Promise<TransferReversal[]>;
}

/** Newest first, then by id, as payouts and transfers are listed. */
export function newestFirst(
  a: { readonly createdAt: Date; readonly id: string },
  b: { readonly createdAt: Date; readonly id: string },
): number {
  return b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}

/** Oldest first, then by id. */
export function oldestFirst(
  a: { readonly createdAt: Date; readonly id: string },
  b: { readonly createdAt: Date; readonly id: string },
): number {
  return -newestFirst(a, b);
}
