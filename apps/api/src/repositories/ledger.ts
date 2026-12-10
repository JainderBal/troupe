import type { Holding, Income, IncomeKind, LedgerEntry, Reconciliation } from '../domain/ledger.js';
import type { EntryTotal, MoneyRange } from '../domain/money-summary.js';
import type { Currency } from '../domain/money.js';
import type { TimePosition } from '../domain/pagination.js';

/** What an income line holds now (#40): its entries' sum, in the currency Stripe settled it in. */
export interface IncomeHeld {
  readonly incomeId: string;
  /** The version of the agreement in force when it was paid; null when none was. */
  readonly agreementVersion: number | null;
  readonly currency: Currency;
  readonly cents: number;
  readonly paidAt: Date;
}

/** A member's referral code in a project (#14). */
export interface ReferralRef {
  readonly projectId: string;
  readonly refCode: string;
}

/** How many payments of one kind a referral code brought (#101). */
export interface ReferralCount extends ReferralRef {
  readonly incomeKind: IncomeKind;
  readonly payments: number;
}

/** A page of a project's income, newest payment first. */
export interface IncomeQuery {
  /** Paid at or after. */
  readonly from: Date | null;
  /** Paid before. */
  readonly to: Date | null;
  readonly kind: IncomeKind | null;
  readonly sourceKey: string | null;
  readonly refCode: string | null;
  /** Where the previous page ended: its last income's `paidAt` and id. */
  readonly before: TimePosition | null;
  readonly limit: number;
}

/** A page of a project's ledger, newest entry first. */
export interface LedgerQuery {
  /** Moved at or after. */
  readonly from: Date | null;
  /** Moved before. */
  readonly to: Date | null;
  /** Where the previous page ended: its last entry's `occurredAt` and id. */
  readonly before: TimePosition | null;
  readonly limit: number;
}

/** A page of a project's reconciliations, newest first. */
export interface ReconciliationQuery {
  readonly before: TimePosition | null;
  readonly limit: number;
}

/** Income: one row per payment and charge (#39). */
export interface IncomeRepository {
  /**
   * Records a payment once: false, changing nothing, when its PaymentIntent or charge is recorded
   * already. Only in a unit of work.
   */
  insert(income: Income): Promise<boolean>;
  get(projectId: string, incomeId: string): Promise<Income | null>;
  /** With `forUpdate`, locks it until the unit ends, so syncs of one charge take turns. */
  byCharge(chargeId: string, options?: { readonly forUpdate?: boolean }): Promise<Income | null>;
  byPaymentIntent(paymentIntentId: string): Promise<Income | null>;
  /** Saves what a sync changed: the settlement, the refunds, the dispute and the status. */
  update(income: Income): Promise<void>;
  list(projectId: string, query: IncomeQuery): Promise<Income[]>;
  /** Whether any income was recorded for the project, which then can't be deleted. */
  exists(projectId: string): Promise<boolean>;
  /** The payments made from the address, compared in lowercase, the earliest paid first (#58). */
  paidBy(email: string): Promise<Income[]>;
  /** Forgets the address on every payment made from it, and returns how many (#58). */
  forgetPayer(email: string): Promise<number>;
}

/**
 * The ledger (#39): append-only. An entry that mirrors a balance transaction is added once per
 * balance transaction and kind, however often it is synced.
 */
export interface LedgerRepository {
  /**
   * Adds the entries the ledger doesn't hold yet, and returns those it added. Only in a unit of
   * work.
   */
  append(entries: readonly LedgerEntry[]): Promise<LedgerEntry[]>;
  list(projectId: string, query: LedgerQuery): Promise<LedgerEntry[]>;
  /** An income's entries, in the order the money moved. */
  ofIncome(incomeId: string): Promise<LedgerEntry[]>;
  /** What the project holds: the sum of its entries in each currency, by currency. */
  holdings(projectId: string): Promise<Holding[]>;
  /** Whether the project paid anyone out (#40): its ledger has a transfer. */
  paidOut(projectId: string): Promise<boolean>;
  /**
   * What the project holds for its payouts (#40), in each currency, by currency: its income less
   * fees, refunds and disputes, less what payouts sent and repaid, plus what came back of it.
   * Members' money for costs (#43, #44) is never in it.
   */
  payable(projectId: string): Promise<Holding[]>;
  /** What each of the project's settled income lines holds now, oldest payment first. */
  incomeHeld(projectId: string): Promise<IncomeHeld[]>;
  /**
   * The project's entries whose money moved in the range, added up by currency, kind and what
   * they are about (#41): a payment's by its income's kind, source and ref code, and Troupe's own
   * by member. In `compareTotals` order.
   */
  totals(projectId: string, range: MoneyRange): Promise<EntryTotal[]>;
  /**
   * How many payments each referral code brought into its project, by income kind (#101): its
   * income entries, as the money page counts each member's backers and buyers (#41). Codes that
   * brought none are left out. By project, code and kind.
   */
  referrals(refs: readonly ReferralRef[]): Promise<ReferralCount[]>;
}

/** Reconciliations, kept as the record of each comparison with Stripe (#39). */
export interface ReconciliationRepository {
  insert(reconciliation: Reconciliation): Promise<void>;
  list(projectId: string, query: ReconciliationQuery): Promise<Reconciliation[]>;
  /** For the daily money check (#59): every project's reconciliations made at `since` or later. */
  since(since: Date, limit: number): Promise<Reconciliation[]>;
}
