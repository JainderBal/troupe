import { isUuid } from './ids.js';
import { isRefCode } from './memberships.js';
import { type Currency, isCurrency } from './money.js';
import { DEFAULT_SOURCE_KEY } from './terms.js';

/**
 * Where a project's income comes from (#39): a backer's pledge (#98), a sale of the finished thing
 * (#38), or a settle-up, money that landed with one member and is paid in to be split (#100).
 */
export const INCOME_KINDS = ['pledge', 'sale', 'settle_up'] as const;
export type IncomeKind = (typeof INCOME_KINDS)[number];

/**
 * Where a line of income stands: `pending_fee` until Troupe has read what Stripe kept of it, then
 * `recorded`, and `partially_refunded` or `refunded` as money goes back to the payer. It is
 * `disputed` while a dispute is open, and stays so once one is lost.
 */
export const INCOME_STATUSES = [
  'pending_fee',
  'recorded',
  'partially_refunded',
  'refunded',
  'disputed',
] as const;
export type IncomeStatus = (typeof INCOME_STATUSES)[number];

/**
 * What a ledger entry records. The first eight mirror Stripe's balance transactions for income:
 * the payment and its fee, a refund, a fee returned or charged with one, a failed refund's money
 * coming back, a dispute's withdrawal and its reinstatement, and a dispute's fee. The rest are
 * Troupe's own movements, which later features record: a member's share of a cost paid in (#43)
 * or released (#44), a cost repaid (#40), and transfers to members and their reversals (#40).
 */
export const LEDGER_ENTRY_KINDS = [
  'income',
  'fee',
  'refund',
  'refund_fee',
  'refund_reversal',
  'dispute',
  'dispute_reversal',
  'dispute_fee',
  'cost_contribution',
  'cost_release',
  'cost_repaid',
  'transfer',
  'transfer_reversal',
] as const;
export type LedgerEntryKind = (typeof LEDGER_ENTRY_KINDS)[number];

export function isIncomeKind(value: unknown): value is IncomeKind {
  return (INCOME_KINDS as readonly unknown[]).includes(value);
}

/**
 * The metadata Troupe puts on every PaymentIntent it creates (#38, #98, #100), so that Stripe's
 * own record of a payment says whose income it is, even for a payment whose webhook never came.
 */
export const PAYMENT_METADATA = {
  projectId: 'troupe_project_id',
  kind: 'troupe_income_kind',
  sourceKey: 'troupe_source_key',
  originId: 'troupe_origin_id',
  refCode: 'troupe_ref_code',
} as const;

/** Whose income a payment is, as Troupe's metadata on it says. */
export interface PaymentTag {
  readonly projectId: string;
  readonly kind: IncomeKind;
  /** The revenue source of the terms it counts under (#95). */
  readonly sourceKey: string;
  /** The pledge, sale or settle-up it pays for; null when its flow keeps no record of its own. */
  readonly originId: string | null;
  /** The ref code of the member whose link brought the payer (#52); null when none did. */
  readonly refCode: string | null;
}

export type PaymentTagReading =
  | { readonly ok: true; readonly tag: PaymentTag }
  /** Not one of Troupe's payments: its metadata names no project. */
  | { readonly ok: false; readonly reason: 'untagged' }
  /** Troupe's, but `field` doesn't hold what Troupe writes there. */
  | { readonly ok: false; readonly reason: 'malformed'; readonly field: keyof PaymentTag };

/** A source key as terms give them: the default source's, or a generated id. */
function isSourceKey(value: string): boolean {
  return value === DEFAULT_SOURCE_KEY || isUuid(value);
}

/** Reads Troupe's metadata on a payment. */
export function readPaymentTag(metadata: Readonly<Record<string, string>>): PaymentTagReading {
  const malformed = (field: keyof PaymentTag): PaymentTagReading => ({
    ok: false,
    reason: 'malformed',
    field,
  });
  const projectId = metadata[PAYMENT_METADATA.projectId];
  if (projectId === undefined) return { ok: false, reason: 'untagged' };
  if (!isUuid(projectId)) return malformed('projectId');
  const kind = metadata[PAYMENT_METADATA.kind];
  if (!isIncomeKind(kind)) return malformed('kind');
  const sourceKey = metadata[PAYMENT_METADATA.sourceKey];
  if (sourceKey === undefined || !isSourceKey(sourceKey)) return malformed('sourceKey');
  const originId = metadata[PAYMENT_METADATA.originId] ?? null;
  if (originId !== null && !isUuid(originId)) return malformed('originId');
  const refCode = metadata[PAYMENT_METADATA.refCode] ?? null;
  if (refCode !== null && !isRefCode(refCode)) return malformed('refCode');
  return { ok: true, tag: { projectId, kind, sourceKey, originId, refCode } };
}

/** The metadata for a payment of `tag`, for the flows that create payments to put on them. */
export function paymentMetadata(tag: PaymentTag): Record<string, string> {
  return {
    [PAYMENT_METADATA.projectId]: tag.projectId,
    [PAYMENT_METADATA.kind]: tag.kind,
    [PAYMENT_METADATA.sourceKey]: tag.sourceKey,
    ...(tag.originId === null ? {} : { [PAYMENT_METADATA.originId]: tag.originId }),
    ...(tag.refCode === null ? {} : { [PAYMENT_METADATA.refCode]: tag.refCode }),
  };
}

/**
 * One of Stripe's balance transactions: how a charge, a refund or a dispute changed Troupe's
 * Stripe balance, in the currency Stripe settled it in. Its net is its amount less its fee.
 */
export interface BalanceMove {
  /** Stripe's id, `txn_…`. */
  readonly id: string;
  /** Signed: positive when money came in. */
  readonly amountCents: number;
  /** What Stripe charged, or (when negative) returned. */
  readonly feeCents: number;
  readonly netCents: number;
  /** Lowercase, as Stripe gives it. */
  readonly currency: string;
  readonly createdAt: Date;
}

/** A refund of a charge, with the money it moved, and the money back if it failed later. */
export interface RefundMoves {
  /** Stripe's id, `re_…`. */
  readonly id: string;
  /** Null while Stripe hasn't moved the money yet. */
  readonly balance: BalanceMove | null;
  readonly failureBalance: BalanceMove | null;
}

/** A dispute of a charge, with the money it moved. */
export interface DisputeMoves {
  /** Stripe's id, `du_…`. */
  readonly id: string;
  /** Stripe's status, such as `needs_response`, `won` or `lost`. */
  readonly status: string;
  /** The funds withdrawn, then reinstated if it was won: none, one or two. */
  readonly balances: readonly BalanceMove[];
}

/** Everything that has moved money for one charge, as Stripe has it now. */
export interface ChargeMoves {
  /** The payment itself; null until Stripe has settled it. */
  readonly balance: BalanceMove | null;
  readonly refunds: readonly RefundMoves[];
  readonly disputes: readonly DisputeMoves[];
}

/** An entry the ledger holds for one balance transaction. */
export interface EntryDraft {
  readonly kind: LedgerEntryKind;
  /** Signed, and never zero. */
  readonly cents: number;
  readonly currency: Currency;
  readonly balanceTransactionId: string;
  readonly occurredAt: Date;
}

/** Stripe settled money in a currency Troupe can't keep accounts in. */
export class UnsupportedSettlement extends Error {
  constructor(move: BalanceMove) {
    super(`Stripe settled ${move.id} in ${move.currency}, which Troupe doesn't keep accounts in.`);
    this.name = 'UnsupportedSettlement';
  }
}

/** A balance transaction's currency, which Troupe must support. */
export function settledCurrency(move: BalanceMove): Currency {
  if (!isCurrency(move.currency)) throw new UnsupportedSettlement(move);
  return move.currency;
}

/** The entries for one balance transaction: its amount, as `kind`, and its fee, unless zero. */
function draftsOf(move: BalanceMove, kind: LedgerEntryKind, feeKind: LedgerEntryKind) {
  const currency = settledCurrency(move);
  const drafts: EntryDraft[] = [];
  const at = { currency, balanceTransactionId: move.id, occurredAt: move.createdAt };
  if (move.amountCents !== 0) drafts.push({ kind, cents: move.amountCents, ...at });
  if (move.feeCents !== 0) drafts.push({ kind: feeKind, cents: -move.feeCents, ...at });
  return drafts;
}

/**
 * The entries that mirror everything that moved money for a charge: the payment and its fee;
 * each refund, a fee that came with it, and its money back if it failed; and each dispute's
 * withdrawal or reinstatement, and its fee. A balance transaction's entries add up to its net,
 * so an income's entries add up to what Stripe holds for it, to the cent. The payment is
 * `income`, or a member's share of a cost paid in (`cost_contribution`, #43).
 *
 * @throws UnsupportedSettlement when Stripe settled any of it in a currency Troupe doesn't support
 */
export function entryDraftsFor(
  moves: ChargeMoves,
  payment: 'income' | 'cost_contribution' = 'income',
): EntryDraft[] {
  const drafts: EntryDraft[] = [];
  if (moves.balance !== null) drafts.push(...draftsOf(moves.balance, payment, 'fee'));
  for (const refund of moves.refunds) {
    if (refund.balance !== null) drafts.push(...draftsOf(refund.balance, 'refund', 'refund_fee'));
    if (refund.failureBalance !== null) {
      drafts.push(...draftsOf(refund.failureBalance, 'refund_reversal', 'refund_fee'));
    }
  }
  for (const dispute of moves.disputes) {
    for (const balance of dispute.balances) {
      const kind = balance.amountCents < 0 ? 'dispute' : 'dispute_reversal';
      drafts.push(...draftsOf(balance, kind, 'dispute_fee'));
    }
  }
  return drafts;
}

/**
 * What Stripe holds of a charge's money for Troupe (#44), in the currency it settled the charge
 * in: everything that moved money for it, netted, which is what its entries add up to. Less
 * Stripe's fee, any refund and any dispute. Null until Stripe settled the charge and each of its
 * refunds.
 *
 * @throws UnsupportedSettlement when Stripe settled any of it in a currency Troupe doesn't support
 */
export function heldOf(
  moves: ChargeMoves,
): { readonly cents: number; readonly currency: Currency } | null {
  if (moves.balance === null || moves.refunds.some(({ balance }) => balance === null)) return null;
  const currency = settledCurrency(moves.balance);
  const cents = entryDraftsFor(moves).reduce((total, draft) => total + draft.cents, 0);
  return { cents, currency };
}

/** The ledger's key for an entry: one of each kind per balance transaction. */
export function entryKey(entry: Pick<EntryDraft, 'balanceTransactionId' | 'kind'>): string {
  return `${entry.balanceTransactionId}:${entry.kind}`;
}

/**
 * Dispute statuses after which income isn't `disputed`: won, an inquiry closed in its favour, or
 * prevented, which Stripe settles with a refund, recorded as one. Their fees are entries all the
 * same.
 */
const DISPUTES_WITHOUT_LOSS: ReadonlySet<string> = new Set(['won', 'warning_closed', 'prevented']);

/**
 * The status that counts of a charge's disputes: an open or lost one's, if any, otherwise any.
 * Stripe disputes a charge at most once, and lists disputes newest first.
 */
export function disputeStatusOf(disputes: readonly Pick<DisputeMoves, 'status'>[]): string | null {
  const costly = disputes.find(({ status }) => !DISPUTES_WITHOUT_LOSS.has(status));
  return (costly ?? disputes[0])?.status ?? null;
}

/** Where a line of income stands, from what Stripe says of its charge. */
export function incomeStatus(input: {
  readonly settled: boolean;
  readonly amountCents: number;
  readonly refundedCents: number;
  readonly disputeStatus: string | null;
}): IncomeStatus {
  if (!input.settled) return 'pending_fee';
  if (input.disputeStatus !== null && !DISPUTES_WITHOUT_LOSS.has(input.disputeStatus)) {
    return 'disputed';
  }
  if (input.refundedCents >= input.amountCents) return 'refunded';
  if (input.refundedCents > 0) return 'partially_refunded';
  return 'recorded';
}

/** What Stripe kept of a payment and what Troupe holds of it, from its balance transaction. */
export interface Settlement {
  readonly balanceTransactionId: string;
  readonly grossCents: number;
  readonly feeCents: number;
  readonly netCents: number;
  /** The currency Stripe settled it in: the payment's own, unless Stripe converted it. */
  readonly currency: Currency;
}

export function settlementOf(move: BalanceMove): Settlement {
  return {
    balanceTransactionId: move.id,
    grossCents: move.amountCents,
    feeCents: move.feeCents,
    netCents: move.netCents,
    currency: settledCurrency(move),
  };
}

/**
 * One payment into a project (#39), recorded once per charge when it is paid. It is never split
 * here: a payout splits it by the agreement version it was paid under (#40).
 */
export interface Income {
  readonly id: string;
  readonly projectId: string;
  readonly kind: IncomeKind;
  readonly sourceKey: string;
  readonly originId: string | null;
  readonly refCode: string | null;
  /** Stripe's ids, `pi_…` and `ch_…`: each recorded once. */
  readonly paymentIntentId: string;
  readonly chargeId: string;
  /** What the payer paid, in the currency they were charged in. */
  readonly amountCents: number;
  readonly currency: Currency;
  /** Null while `pending_fee`. */
  readonly settlement: Settlement | null;
  /** How much of `amountCents` went back to the payer. */
  readonly refundedCents: number;
  /** The status of its dispute, as Stripe has it; null when there is none. */
  readonly disputeStatus: string | null;
  readonly status: IncomeStatus;
  /** The version of the agreement in force when it was paid (#17); null when none was. */
  readonly agreementVersion: number | null;
  /** From the payment's billing details. Only owners see them. */
  readonly payerEmail: string | null;
  /** ISO 3166 alpha-2, such as `CA`. */
  readonly payerCountry: string | null;
  /** When the payer paid: when Stripe created the charge. */
  readonly paidAt: Date;
  readonly recordedAt: Date;
  readonly updatedAt: Date;
}

/**
 * One line of a project's ledger (#39). The ledger is append-only: a correction is a new entry.
 * What a project holds is the sum of its entries, in each currency.
 */
export interface LedgerEntry {
  readonly id: string;
  readonly projectId: string;
  readonly kind: LedgerEntryKind;
  /** Signed: money in is positive, money out negative. Never zero. */
  readonly cents: number;
  readonly currency: Currency;
  /** The income it belongs to, for the entries of a payment. */
  readonly incomeId: string | null;
  /** The member it is about, for a cost share or a transfer (#40, #43). */
  readonly memberId: string | null;
  /** The balance transaction it mirrors, `txn_…`; null for Troupe's own movements. */
  readonly balanceTransactionId: string | null;
  /** When the money moved. */
  readonly occurredAt: Date;
  readonly recordedAt: Date;
}

/** What a project holds in one currency. */
export interface Holding {
  readonly currency: Currency;
  readonly cents: number;
}

/**
 * What a project holds: everything that came in, less fees, refunds, disputes and everything paid
 * out. It is the sum of its ledger entries, in each currency, in alphabetical order of currency.
 */
export function holdingsOf(
  entries: readonly Pick<LedgerEntry, 'cents' | 'currency'>[],
): readonly Holding[] {
  const totals = new Map<Currency, number>();
  for (const { currency, cents } of entries) {
    totals.set(currency, (totals.get(currency) ?? 0) + cents);
  }
  return [...totals]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, cents]) => ({ currency, cents }));
}

/** How far back a reconciliation looks: Stripe's succeeded payments of the last three days. */
export const RECONCILIATION_WINDOW_MS = 3 * 24 * 60 * 60_000;

/**
 * What a reconciliation found and couldn't fix: a payment it couldn't record, one whose amount
 * differs from Stripe's, a fee still unread a day after the payment, or refunds or a dispute
 * that still differ from Stripe's after it synced them.
 */
export const MISMATCH_CODES = [
  'not_recorded',
  'amount_differs',
  'fee_pending',
  'refunds_differ',
  'dispute_differs',
] as const;
export type MismatchCode = (typeof MISMATCH_CODES)[number];

/** How long a fee may stay unread before a reconciliation reports it. */
export const FEE_PENDING_LIMIT_MS = 24 * 60 * 60_000;

export interface Mismatch {
  readonly code: MismatchCode;
  readonly paymentIntentId: string;
  readonly incomeId: string | null;
  /** For owners: what differs, in a sentence. */
  readonly message: string;
}

/** The most mismatches a reconciliation keeps. */
export const MAX_MISMATCHES = 100;

/**
 * One comparison of a project's ledger with Stripe (#39): by the daily sweep, or on demand by an
 * owner. It records the payments it found missing through the same path as their webhooks.
 */
export interface Reconciliation {
  readonly id: string;
  readonly projectId: string;
  /** The owner who asked for it; null for the daily sweep. */
  readonly requestedBy: string | null;
  /** The payments Stripe created in this window were compared. */
  readonly windowStart: Date;
  readonly windowEnd: Date;
  /** The project's payments compared. */
  readonly checked: number;
  /** The ones it recorded because the ledger was missing them. */
  readonly recorded: number;
  readonly mismatches: readonly Mismatch[];
  readonly createdAt: Date;
}
