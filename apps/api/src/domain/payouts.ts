import { allocateWeighted, type Weight } from './allocation.js';
import { Conflict, InvalidState, NotFound, Validation } from './errors.js';
import type { Currency } from './money.js';
import { type ApprovedDelivery, piecesOf } from './reviews.js';
import type { Deliverable, LeaverRule, SplitLine } from './terms.js';

/**
 * A payout (#40) is `proposed` while everyone decides on its statement, `approved` once every
 * owner and member approved the same version, `paying` while its transfers go, and `paid` once
 * none is left to send; or `declined`, by anyone, with a comment.
 */
export const PAYOUT_STATUSES = ['proposed', 'approved', 'paying', 'paid', 'declined'] as const;
export type PayoutStatus = (typeof PAYOUT_STATUSES)[number];

/** The payouts whose statements paid money out, or will. */
export const PAID_OUT_STATUSES: readonly PayoutStatus[] = ['approved', 'paying', 'paid'];

/**
 * A transfer to one member's payout account: `held` while the account can't receive money,
 * `pending` until it is sent, `sent`, `failed` when Stripe refused it (sent again later), and
 * `reversed` or `partially_reversed` once money came back from it.
 */
export const TRANSFER_STATUSES = [
  'held',
  'pending',
  'sent',
  'failed',
  'reversed',
  'partially_reversed',
] as const;
export type TransferStatus = (typeof TRANSFER_STATUSES)[number];

/** The statuses of a transfer whose money hasn't left Troupe yet. */
export const UNSENT_STATUSES: readonly TransferStatus[] = ['held', 'pending', 'failed'];

/**
 * Money taken back from a member after a refund or a lost dispute of income a payout paid out:
 * `pending` until Troupe takes it, `reversed` once it came back from their transfer, or off a
 * transfer not yet sent, and `carried` when some of it couldn't, which they owe the project until
 * their next transfers in it, in its currency, pay it down.
 */
export const REVERSAL_STATUSES = ['pending', 'reversed', 'carried'] as const;
export type ReversalStatus = (typeof REVERSAL_STATUSES)[number];

export const MAX_PAYOUT_COMMENT_LENGTH = 1_000;
/** How long a transfer is held before its member is reminded to set up their payout account. */
export const HELD_REMINDER_MS = 14 * 24 * 60 * 60_000;

/**
 * The metadata Troupe puts on each transfer and reversal it makes (#40), so Stripe's own record
 * says whose money it is.
 */
export const TRANSFER_METADATA = {
  projectId: 'troupe_project_id',
  payoutId: 'troupe_payout_id',
  transferId: 'troupe_transfer_id',
  reversalId: 'troupe_reversal_id',
} as const;

/** One line of a statement: who gets what, and why. */
export type StatementLine =
  /** A member repaid their share of an approved cost (#42–#44), when the terms say so. */
  | {
      readonly kind: 'cost_repaid';
      readonly userId: string;
      readonly costId: string;
      readonly cents: number;
    }
  /** A fixed amount the terms pay (#95), as far as it is earned and not paid already. */
  | { readonly kind: 'fixed'; readonly userId: string; readonly cents: number }
  /** A share of what's left, by the agreement version the income was paid under. */
  | {
      readonly kind: 'share';
      readonly userId: string;
      readonly agreementVersion: number;
      readonly cents: number;
    }
  /** Money nobody earned a share of: the project keeps it for a later payout. */
  | { readonly kind: 'held'; readonly agreementVersion: number; readonly cents: number };

/** Part of an income line: the part a statement covers, or the part not paid out yet. */
export interface IncomePart {
  readonly incomeId: string;
  /** The version of the agreement in force when it was paid; null when none was. */
  readonly agreementVersion: number | null;
  readonly cents: number;
}

/** What one person gets from a statement. */
export interface Payee {
  readonly userId: string;
  /** Everything their lines give them. */
  readonly grossCents: number;
  /** What it takes back of what they owe the project after an earlier reversal. */
  readonly recoveredCents: number;
  /** What their transfer sends: gross less recovered. */
  readonly transferCents: number;
  /** Of the transfer, the costs it repays them, which the ledger records as such. */
  readonly costRepaidCents: number;
}

/**
 * A payout's statement: what the project holds for paying out in one currency, and where every
 * cent of it goes, line by line. Its lines add up to `heldCents` exactly.
 */
export interface Statement {
  readonly currency: Currency;
  readonly heldCents: number;
  /** The income it pays out, oldest first: everything its lines pay, but what they hold back. */
  readonly income: readonly IncomePart[];
  readonly lines: readonly StatementLine[];
  /** Everyone a line pays, in the order of their first. */
  readonly payees: readonly Payee[];
}

/** An agreement version as a statement reads it: who is paid what, for which deliverables. */
export interface PayTerms {
  readonly version: number;
  readonly split: readonly SplitLine[];
  readonly deliverables: readonly Deliverable[];
}

/** The agreement in force, whose rules a statement follows. */
export interface PayRules extends PayTerms {
  readonly currency: Currency;
  readonly costsRepaidFirst: boolean;
  readonly leaverRule: LeaverRule;
}

/** What members are still owed back of one approved cost. */
export interface CostOwed {
  readonly costId: string;
  /** Each member's share still owed, in the order the cost lists them. */
  readonly shares: readonly { readonly userId: string; readonly cents: number }[];
}

export interface StatementInput {
  readonly currency: Currency;
  /** What the project holds for paying out in this currency, at least 0. */
  readonly heldCents: number;
  readonly rules: PayRules;
  /** The earlier agreement versions that income not paid out yet was paid under. */
  readonly versions: ReadonlyMap<number, PayTerms>;
  /** Income not paid out yet, in this currency, each part above 0, oldest first. */
  readonly uncovered: readonly IncomePart[];
  /** The approved costs in this currency still owed back, oldest first. */
  readonly costs: readonly CostOwed[];
  /** What earlier payouts paid each person of their fixed amounts, in the terms' currency. */
  readonly fixedPaid: ReadonlyMap<string, number>;
  /** The project's approved work, oldest approved first (#34). */
  readonly approved: readonly ApprovedDelivery[];
  /** Everyone who has left the project: the leaver rule says what they keep. */
  readonly leavers: ReadonlySet<string>;
  /** What each person owes the project in this currency after a reversal that couldn't be made. */
  readonly carried: ReadonlyMap<string, number>;
}

/** Whoever earned a member's pay, and how much of it, out of `denominator`. */
interface Earning {
  readonly line: SplitLine;
  readonly parts: ReadonlyMap<string, bigint>;
  readonly denominator: bigint;
}

function gcd(a: bigint, b: bigint): bigint {
  return b === 0n ? a : gcd(b, a % b);
}

function lcm(a: bigint, b: bigint): bigint {
  return (a / gcd(a, b)) * b;
}

/**
 * Who earned each member's pay in an agreement version (#40): it is divided evenly between their
 * deliverables, and each deliverable's part is earned piece by piece, up to its quantity, by
 * whoever handed in its approved pieces, oldest approval first. So a part someone else finished
 * pays whoever finished it. A member with no deliverables earns all of it. Nobody in `forfeited`
 * earns anything.
 */
function earnings(
  terms: PayTerms,
  approved: readonly ApprovedDelivery[],
  forfeited: ReadonlySet<string>,
): Earning[] {
  return terms.split.map((line) => {
    const deliverables = terms.deliverables.filter(({ userId }) => userId === line.userId);
    const parts = new Map<string, bigint>();
    const credit = (userId: string, weight: bigint) => {
      if (weight > 0n && !forfeited.has(userId)) {
        parts.set(userId, (parts.get(userId) ?? 0n) + weight);
      }
    };
    if (deliverables.length === 0) {
      credit(line.userId, 1n);
      return { line, parts, denominator: 1n };
    }
    const count = BigInt(deliverables.length);
    const denominator =
      count * deliverables.reduce((all, { quantity }) => lcm(all, BigInt(quantity)), 1n);
    for (const deliverable of deliverables) {
      const piece = denominator / (count * BigInt(deliverable.quantity));
      let counted = 0;
      for (const { submission, revision } of approved) {
        if (counted >= deliverable.quantity) break;
        if (submission.deliverableKey !== deliverable.key) continue;
        const taken = Math.min(piecesOf(revision), deliverable.quantity - counted);
        counted += taken;
        credit(submission.submittedBy, BigInt(taken) * piece);
      }
    }
    return { line, parts, denominator };
  });
}

/** Who earns nothing by the leaver rule: everyone who left, under `forfeit`. */
function forfeitedBy(leaverRule: LeaverRule, leavers: ReadonlySet<string>): ReadonlySet<string> {
  return leaverRule === 'forfeit' ? leavers : new Set<string>();
}

/**
 * The fixed amounts each person earned, in the terms' currency: each fixed amount split by who
 * earned its parts. Nobody is paid the parts nobody earned.
 */
export function earnedFixed(
  rules: PayRules,
  approved: readonly ApprovedDelivery[],
  leavers: ReadonlySet<string>,
): Map<string, number> {
  const earned = new Map<string, number>();
  const forfeited = forfeitedBy(rules.leaverRule, leavers);
  for (const { line, parts, denominator } of earnings(rules, approved, forfeited)) {
    if (line.kind !== 'fixed') continue;
    const weights: Weight[] = [...parts].map(([key, weight]) => ({ key, weight }));
    const unearned = denominator - weights.reduce((sum, { weight }) => sum + weight, 0n);
    // An empty key is nobody's: it holds the part nobody earned.
    for (const { key, amountCents } of allocateWeighted(line.cents, [
      ...weights,
      { key: '', weight: unearned },
    ])) {
      if (key !== '' && amountCents > 0) earned.set(key, (earned.get(key) ?? 0) + amountCents);
    }
  }
  return earned;
}

/**
 * The weight of each person's earned shares in an agreement version: each share's basis points as
 * far as its parts were earned, over one denominator. A part nobody earned weighs nothing, so what
 * it would have had goes to everyone who earned theirs, in proportion.
 */
export function earnedShareWeights(
  terms: PayTerms,
  leaverRule: LeaverRule,
  approved: readonly ApprovedDelivery[],
  leavers: ReadonlySet<string>,
): Weight[] {
  const shares = earnings(terms, approved, forfeitedBy(leaverRule, leavers)).filter(
    ({ line }) => line.kind === 'share',
  );
  const common = shares.reduce((all, { denominator }) => lcm(all, denominator), 1n);
  const weights = new Map<string, bigint>();
  for (const { line, parts, denominator } of shares) {
    if (line.kind !== 'share') continue;
    for (const [userId, part] of parts) {
      const weight = BigInt(line.bps) * part * (common / denominator);
      weights.set(userId, (weights.get(userId) ?? 0n) + weight);
    }
  }
  return [...weights].filter(([, weight]) => weight > 0n).map(([key, weight]) => ({ key, weight }));
}

/** `cents` among `owed`: in full if there is enough, otherwise in proportion to what each is owed. */
function payUpTo<T extends { readonly cents: number }>(
  owed: readonly T[],
  cents: number,
): { readonly item: T; readonly cents: number }[] {
  const total = owed.reduce((sum, item) => sum + item.cents, 0);
  if (total <= cents) return owed.map((item) => ({ item, cents: item.cents }));
  const paid = allocateWeighted(
    cents,
    owed.map((item, index) => ({ key: String(index), weight: BigInt(item.cents) })),
  );
  return owed.map((item, index) => ({ item, cents: paid[index]?.amountCents ?? 0 }));
}

/** The oldest income parts first, up to `cents`. */
function cover(uncovered: readonly IncomePart[], cents: number): IncomePart[] {
  const covered: IncomePart[] = [];
  let left = cents;
  for (const part of uncovered) {
    if (left <= 0) break;
    const taken = Math.min(part.cents, left);
    covered.push({ ...part, cents: taken });
    left -= taken;
  }
  return covered;
}

/**
 * A payout's statement (#40): everything the project holds for paying out in one currency,
 * Stripe's fees already taken from each income line (#39), paid in the order the terms agree:
 *
 * 1. approved costs repaid to whoever paid them, oldest first, when the terms say so
 *    (`costsRepaidFirst`), in the cost's currency;
 * 2. fixed amounts, as far as they are earned and not paid already, in the terms' currency; when
 *    there isn't enough, each is paid in proportion, and the rest waits for a later payout;
 * 3. shares: the rest, divided between agreement versions in proportion to the income not paid
 *    out yet that each was paid under (income paid under none counts under the one in force), and
 *    each version's part split by the shares its members earned. A part nobody earned is `held`
 *    for a later payout.
 *
 * Each person's lines then pay down what they owe the project, and their transfer sends the rest.
 * The statement covers the oldest income first, up to what its lines pay out.
 */
export function buildStatement(input: StatementInput): Statement {
  const { currency, rules, approved, leavers } = input;
  const lines: StatementLine[] = [];
  let left = input.heldCents;

  if (rules.costsRepaidFirst) {
    for (const cost of input.costs) {
      if (left === 0) break;
      const owed = cost.shares.filter(({ cents }) => cents > 0);
      for (const { item, cents } of payUpTo(owed, left)) {
        if (cents === 0) continue;
        lines.push({ kind: 'cost_repaid', userId: item.userId, costId: cost.costId, cents });
        left -= cents;
      }
    }
  }

  if (currency === rules.currency && left > 0) {
    const owed = [...earnedFixed(rules, approved, leavers)]
      .map(([userId, cents]) => ({ userId, cents: cents - (input.fixedPaid.get(userId) ?? 0) }))
      .filter(({ cents }) => cents > 0);
    for (const { item, cents } of payUpTo(owed, left)) {
      if (cents === 0) continue;
      lines.push({ kind: 'fixed', userId: item.userId, cents });
      left -= cents;
    }
  }

  if (left > 0) {
    const byVersion = new Map<number, number>();
    for (const { agreementVersion, cents } of input.uncovered) {
      const version = agreementVersion ?? rules.version;
      byVersion.set(version, (byVersion.get(version) ?? 0) + cents);
    }
    const versions = [...byVersion].sort(([a], [b]) => a - b);
    const parts =
      versions.length === 0
        ? [{ key: String(rules.version), amountCents: left }]
        : allocateWeighted(
            left,
            versions.map(([version, cents]) => ({ key: String(version), weight: BigInt(cents) })),
          );
    // Parts nobody earned come after every version's shares, last in the agreed order.
    const held: StatementLine[] = [];
    for (const { key, amountCents } of parts) {
      if (amountCents === 0) continue;
      const version = Number(key);
      const terms = version === rules.version ? rules : input.versions.get(version);
      if (terms === undefined) throw new Error(`Agreement version ${key} is missing.`);
      const weights = earnedShareWeights(terms, rules.leaverRule, approved, leavers);
      if (weights.length === 0) {
        held.push({ kind: 'held', agreementVersion: version, cents: amountCents });
        continue;
      }
      for (const share of allocateWeighted(amountCents, weights)) {
        if (share.amountCents === 0) continue;
        lines.push({
          kind: 'share',
          userId: share.key,
          agreementVersion: version,
          cents: share.amountCents,
        });
      }
    }
    lines.push(...held);
  }

  const heldBack = lines.reduce((sum, line) => sum + (line.kind === 'held' ? line.cents : 0), 0);
  return {
    currency,
    heldCents: input.heldCents,
    income: cover(input.uncovered, input.heldCents - heldBack),
    lines,
    payees: payeesOf(lines, input.carried),
  };
}

/** Everyone a statement's lines pay, in the order of their first line. */
function payeesOf(lines: readonly StatementLine[], carried: ReadonlyMap<string, number>): Payee[] {
  const totals = new Map<string, { gross: number; costs: number }>();
  for (const line of lines) {
    if (line.kind === 'held') continue;
    const total = totals.get(line.userId) ?? { gross: 0, costs: 0 };
    total.gross += line.cents;
    if (line.kind === 'cost_repaid') total.costs += line.cents;
    totals.set(line.userId, total);
  }
  return [...totals].map(([userId, { gross, costs }]) => {
    const recoveredCents = Math.min(Math.max(carried.get(userId) ?? 0, 0), gross);
    const transferCents = gross - recoveredCents;
    return {
      userId,
      grossCents: gross,
      recoveredCents,
      transferCents,
      costRepaidCents: Math.min(costs, transferCents),
    };
  });
}

/** A value with its objects' keys in order, so that one stored as jsonb compares the same. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, entry]) => [key, canonical(entry)]),
  );
}

/** Whether two statements say the same, cent for cent, however their keys are ordered. */
export function sameStatement(a: Statement, b: Statement): boolean {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

/**
 * The order a statement's lines give money back in: the last paid first, so shares, then fixed
 * amounts, then costs repaid. What it held back was never paid out, so it gives none.
 */
const UNWIND_ORDER: readonly StatementLine['kind'][] = ['share', 'fixed', 'cost_repaid'];

/** What one line gives back, by its index in the statement. */
export interface LineBack {
  readonly index: number;
  readonly cents: number;
}

/**
 * How a statement gives back `cents` of what it paid out, when income it covered is refunded or
 * lost to a dispute (#40): from the bottom of the agreed order up, each kind of line in proportion
 * to what its lines still hold. Takes the lines as they stand after earlier unwinds.
 *
 * @throws Error when `cents` is more than the lines hold
 */
export function unwindLines(lines: readonly StatementLine[], cents: number): LineBack[] {
  const taken: LineBack[] = [];
  let left = cents;
  for (const kind of UNWIND_ORDER) {
    if (left === 0) break;
    const ofKind = lines
      .map((line, index) => ({ index, kind: line.kind, cents: line.cents }))
      .filter((line) => line.kind === kind && line.cents > 0);
    const total = ofKind.reduce((sum, line) => sum + line.cents, 0);
    if (total === 0) continue;
    for (const { item, cents: back } of payUpTo(ofKind, Math.min(left, total))) {
      if (back === 0) continue;
      taken.push({ index: item.index, cents: back });
      left -= back;
    }
  }
  if (left > 0)
    throw new Error(`A statement can't give back ${String(cents)} cents: it paid less.`);
  return taken.sort((a, b) => a.index - b.index);
}

/** A statement's lines less what unwinds took back from them. */
export function linesAfter(
  lines: readonly StatementLine[],
  unwinds: readonly Pick<PayoutUnwind, 'lines'>[],
): StatementLine[] {
  const back = new Map<number, number>();
  for (const unwind of unwinds) {
    for (const { index, cents } of unwind.lines) back.set(index, (back.get(index) ?? 0) + cents);
  }
  return lines.map((line, index) => ({ ...line, cents: line.cents - (back.get(index) ?? 0) }));
}

/** What each person gives back of a statement's lines. */
export function givenBack(
  lines: readonly StatementLine[],
  back: readonly LineBack[],
): Map<string, number> {
  const byUser = new Map<string, number>();
  for (const { index, cents } of back) {
    const line = lines[index];
    if (line === undefined || line.kind === 'held') continue;
    byUser.set(line.userId, (byUser.get(line.userId) ?? 0) + cents);
  }
  return byUser;
}

/** A payout that paid money out, with what refunds took back of it since. */
export interface PaidOut {
  readonly payout: Pick<Payout, 'id' | 'statement'>;
  readonly unwinds: readonly Pick<PayoutUnwind, 'incomeId' | 'cents' | 'lines'>[];
}

/** What a payout still covers of an income line, after its unwinds. */
function coveredBy(paidOut: PaidOut, incomeId: string): number {
  const covered = paidOut.payout.statement.income
    .filter((part) => part.incomeId === incomeId)
    .reduce((sum, part) => sum + part.cents, 0);
  const unwound = paidOut.unwinds
    .filter((unwind) => unwind.incomeId === incomeId)
    .reduce((sum, unwind) => sum + unwind.cents, 0);
  return covered - unwound;
}

/** One payout's part in giving back an income line's money. */
export interface UnwindPlan {
  readonly payoutId: string;
  readonly cents: number;
  readonly lines: readonly LineBack[];
}

/**
 * Which payouts give back how much, when an income line holds `shortCents` less than payouts paid
 * out of it (#40): the newest payout first, each up to what it covers of the line.
 */
export function unwindsFor(
  incomeId: string,
  shortCents: number,
  paidOut: readonly PaidOut[],
): UnwindPlan[] {
  const plans: UnwindPlan[] = [];
  let left = shortCents;
  for (const one of [...paidOut].reverse()) {
    if (left <= 0) break;
    const cents = Math.min(coveredBy(one, incomeId), left);
    if (cents <= 0) continue;
    const lines = unwindLines(linesAfter(one.payout.statement.lines, one.unwinds), cents);
    plans.push({ payoutId: one.payout.id, cents, lines });
    left -= cents;
  }
  return plans;
}

/**
 * What payouts in one currency paid out so far, after unwinds: of each income line, of each
 * person's fixed amounts, and of each cost to each person (keyed `costId:userId`).
 */
export function paidSoFar(paidOut: readonly PaidOut[]): {
  readonly income: Map<string, number>;
  readonly fixed: Map<string, number>;
  readonly costs: Map<string, number>;
} {
  const income = new Map<string, number>();
  const fixed = new Map<string, number>();
  const costs = new Map<string, number>();
  const add = (map: Map<string, number>, key: string, cents: number) =>
    map.set(key, (map.get(key) ?? 0) + cents);
  for (const { payout, unwinds } of paidOut) {
    for (const part of payout.statement.income) add(income, part.incomeId, part.cents);
    for (const unwind of unwinds) add(income, unwind.incomeId, -unwind.cents);
    for (const line of linesAfter(payout.statement.lines, unwinds)) {
      if (line.kind === 'fixed') add(fixed, line.userId, line.cents);
      if (line.kind === 'cost_repaid') add(costs, `${line.costId}:${line.userId}`, line.cents);
    }
  }
  return { income, fixed, costs };
}

/**
 * What each person owes a project in one currency: what reversals couldn't take back, less what
 * payouts in it have recovered since.
 */
export function carriedBalances(
  reversals: readonly Pick<TransferReversal, 'userId' | 'carriedCents'>[],
  paidOut: readonly Pick<Payout, 'statement'>[],
): Map<string, number> {
  const owed = new Map<string, number>();
  for (const { userId, carriedCents } of reversals) {
    if (carriedCents > 0) owed.set(userId, (owed.get(userId) ?? 0) + carriedCents);
  }
  for (const { statement } of paidOut) {
    for (const { userId, recoveredCents } of statement.payees) {
      if (recoveredCents > 0) owed.set(userId, (owed.get(userId) ?? 0) - recoveredCents);
    }
  }
  return new Map([...owed].filter(([, cents]) => cents > 0));
}

/** Who has approved the current version of a payout's statement, and when. */
export interface PayoutApproval {
  readonly userId: string;
  readonly at: Date;
}

/** A payout of what a project holds in one currency, once it has shipped (#40). */
export interface Payout {
  readonly id: string;
  readonly projectId: string;
  /** 1, 2, 3, … within the project. */
  readonly number: number;
  readonly currency: Currency;
  readonly status: PayoutStatus;
  /** 1 at first; each change to the statement before the last approval adds one. */
  readonly statementVersion: number;
  readonly statement: Statement;
  /** The owner who proposed it; null when Troupe did, as the project was completed. */
  readonly proposedBy: string | null;
  /** Who approved the current statement version, in the order they did. */
  readonly approvals: readonly PayoutApproval[];
  readonly declinedBy: string | null;
  /** Why, as whoever declined it wrote it. */
  readonly comment: string | null;
  readonly approvedAt: Date | null;
  readonly declinedAt: Date | null;
  readonly paidAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export function newPayout(input: {
  readonly id: string;
  readonly projectId: string;
  readonly number: number;
  readonly statement: Statement;
  readonly proposedBy: string | null;
  readonly now: Date;
}): Payout {
  return {
    id: input.id,
    projectId: input.projectId,
    number: input.number,
    currency: input.statement.currency,
    status: 'proposed',
    statementVersion: 1,
    statement: input.statement,
    proposedBy: input.proposedBy,
    approvals: [],
    declinedBy: null,
    comment: null,
    approvedAt: null,
    declinedAt: null,
    paidAt: null,
    createdAt: input.now,
    updatedAt: input.now,
  };
}

export function payoutNotFound(): NotFound {
  return new NotFound('payout_not_found', 'There is no such payout in this project.');
}

function payoutNotOpen(payout: Payout): InvalidState {
  return new InvalidState('payout_not_open', 'This payout is no longer open to approve.', {
    details: { status: payout.status },
  });
}

/** Who still has to approve the current version, of `deciders`, in their order. */
export function payoutAwaiting(payout: Payout, deciders: readonly string[]): string[] {
  const approved = new Set(payout.approvals.map(({ userId }) => userId));
  return deciders.filter((userId) => !approved.has(userId));
}

/**
 * The next version of the statement, which everyone approves again.
 *
 * @throws InvalidState `payout_not_open`
 */
export function restatedPayout(payout: Payout, statement: Statement, now: Date): Payout {
  if (payout.status !== 'proposed') throw payoutNotOpen(payout);
  return {
    ...payout,
    statementVersion: payout.statementVersion + 1,
    statement,
    approvals: [],
    updatedAt: now,
  };
}

/**
 * Checks a person answers the version they read.
 *
 * @throws InvalidState `payout_not_open`; Conflict `payout_statement_superseded`
 */
export function assertStatementVersion(payout: Payout, version: number): void {
  if (payout.status !== 'proposed') throw payoutNotOpen(payout);
  if (version !== payout.statementVersion) throw statementSuperseded(payout);
}

/** The statement changed since the person read it. */
export function statementSuperseded(payout: Pick<Payout, 'statementVersion'>): Conflict {
  return new Conflict(
    'payout_statement_superseded',
    `This payout's statement is at version ${String(payout.statementVersion)} now: read it ` +
      'again before you answer.',
    { details: { statementVersion: payout.statementVersion } },
  );
}

/** Adds a person's approval of the current version; approving again changes nothing. */
export function withPayoutApproval(payout: Payout, userId: string, now: Date): Payout {
  if (payout.approvals.some((approval) => approval.userId === userId)) return payout;
  return { ...payout, approvals: [...payout.approvals, { userId, at: now }], updatedAt: now };
}

export function approvedPayout(payout: Payout, now: Date): Payout {
  return { ...payout, status: 'approved', approvedAt: now, updatedAt: now };
}

/** @throws Validation `payout_comment_invalid` */
export function declinedPayout(payout: Payout, userId: string, comment: string, now: Date): Payout {
  const trimmed = comment.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_PAYOUT_COMMENT_LENGTH) {
    const max = MAX_PAYOUT_COMMENT_LENGTH.toLocaleString('en-US');
    throw new Validation('payout_comment_invalid', `Say why, in 1 to ${max} characters.`, [
      { path: 'comment', code: 'payout_comment_invalid', message: 'Say why you decline it.' },
    ]);
  }
  return {
    ...payout,
    status: 'declined',
    declinedBy: userId,
    comment: trimmed,
    declinedAt: now,
    updatedAt: now,
  };
}

/**
 * An approved payout as its transfers stand: `paid` once each has gone, or has nothing left to
 * send; otherwise `paying`. Null when that changes nothing.
 */
export function payoutProgress(
  payout: Payout,
  transfers: readonly Pick<Transfer, 'status' | 'amountCents'>[],
  now: Date,
): Payout | null {
  if (payout.status !== 'approved' && payout.status !== 'paying') return null;
  const settled = transfers.every(
    ({ status, amountCents }) => !UNSENT_STATUSES.includes(status) || amountCents === 0,
  );
  if (settled) return { ...payout, status: 'paid', paidAt: now, updatedAt: now };
  return payout.status === 'paying' ? null : { ...payout, status: 'paying', updatedAt: now };
}

/** One member's transfer from a payout. */
export interface Transfer {
  readonly id: string;
  readonly payoutId: string;
  readonly projectId: string;
  readonly userId: string;
  /** Their membership of the project, current or ended. */
  readonly membershipId: string;
  /** What it sends: what the statement gives them, less what came off it before it was sent. */
  readonly amountCents: number;
  /** Of it, the costs it repays them (#44), which the ledger records as `cost_repaid`. */
  readonly costRepaidCents: number;
  readonly currency: Currency;
  readonly status: TransferStatus;
  /** `tr_…`, once sent. */
  readonly stripeTransferId: string | null;
  /** What Stripe has taken back of it since it was sent, as Stripe says. */
  readonly reversedCents: number;
  /** Why Stripe last refused it. */
  readonly lastError: string | null;
  /** When a job claimed it to send it: until it is sent or refused, nothing else changes it. */
  readonly sendingAt: Date | null;
  /** When its member was reminded that it waits for their payout account. */
  readonly heldRemindedAt: Date | null;
  readonly sentAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export function newTransfer(input: {
  readonly id: string;
  readonly payout: Pick<Payout, 'id' | 'projectId' | 'currency'>;
  readonly payee: Payee;
  readonly membershipId: string;
  /** Whether the member's payout account can receive money now. */
  readonly ready: boolean;
  readonly now: Date;
}): Transfer {
  return {
    id: input.id,
    payoutId: input.payout.id,
    projectId: input.payout.projectId,
    userId: input.payee.userId,
    membershipId: input.membershipId,
    amountCents: input.payee.transferCents,
    costRepaidCents: input.payee.costRepaidCents,
    currency: input.payout.currency,
    status: input.ready ? 'pending' : 'held',
    stripeTransferId: null,
    reversedCents: 0,
    lastError: null,
    sendingAt: null,
    heldRemindedAt: null,
    sentAt: null,
    createdAt: input.now,
    updatedAt: input.now,
  };
}

/**
 * The idempotency key that sends one member's transfer from one payout once. It names the amount,
 * since an unwind can lower a transfer that hasn't gone yet, and Stripe refuses a key used again
 * with another amount.
 */
export function transferKey(
  transfer: Pick<Transfer, 'payoutId' | 'membershipId' | 'amountCents'>,
): string {
  return `transfer:${transfer.payoutId}:${transfer.membershipId}:${String(transfer.amountCents)}`;
}

/** The group of a payout's transfers at Stripe. */
export function payoutGroup(payoutId: string): string {
  return `payout_${payoutId}`;
}

/** The status of a sent transfer, from what Stripe took back of it. */
export function sentStatus(amountCents: number, reversedCents: number): TransferStatus {
  if (reversedCents <= 0) return 'sent';
  return reversedCents >= amountCents ? 'reversed' : 'partially_reversed';
}

/** What a payout's statement no longer covers of an income line, after a refund or a dispute. */
export interface PayoutUnwind {
  readonly id: string;
  readonly payoutId: string;
  readonly projectId: string;
  readonly incomeId: string;
  readonly currency: Currency;
  /** How much less of the income the payout covers. */
  readonly cents: number;
  /** What each of the statement's lines gave back. */
  readonly lines: readonly LineBack[];
  readonly createdAt: Date;
}

/** What one member gives back of a payout after an unwind. */
export interface TransferReversal {
  readonly id: string;
  readonly unwindId: string;
  readonly payoutId: string;
  readonly projectId: string;
  readonly userId: string;
  /** Their transfer from the payout; null when the statement sent them nothing. */
  readonly transferId: string | null;
  readonly currency: Currency;
  readonly cents: number;
  /** What came back from their transfer, or off it before it was sent. */
  readonly reversedCents: number;
  /** What they still owe, which their next transfers in the project pay down. */
  readonly carriedCents: number;
  /** `trr_…`, once Stripe took money back. */
  readonly stripeReversalId: string | null;
  readonly status: ReversalStatus;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** The idempotency key that takes one reversal back from a transfer once. */
export function reversalKey(reversal: Pick<TransferReversal, 'id'>): string {
  return `reversal:${reversal.id}`;
}

/** A reversal once done: what came back, and what is carried. */
export function doneReversal(
  reversal: TransferReversal,
  reversedCents: number,
  stripeReversalId: string | null,
  now: Date,
): TransferReversal {
  const carriedCents = reversal.cents - reversedCents;
  return {
    ...reversal,
    reversedCents,
    carriedCents,
    stripeReversalId,
    status: carriedCents > 0 ? 'carried' : 'reversed',
    updatedAt: now,
  };
}

/** Another payout in the currency is open: answer it first. */
export function payoutOpen(open: Pick<Payout, 'id' | 'currency'>): Conflict {
  return new Conflict(
    'payout_open',
    `A payout in ${open.currency.toUpperCase()} is waiting for approval: approve or decline it ` +
      'first.',
    { details: { payoutId: open.id } },
  );
}

/** Nothing is held to pay out in the currency. */
export function nothingToPayOut(currency: Currency): InvalidState {
  return new InvalidState(
    'nothing_to_pay_out',
    `The project holds nothing to pay out in ${currency.toUpperCase()}.`,
    { details: { currency } },
  );
}

/** Backers' money waits until the project ships: payouts are for a completed project. */
export function projectNotDone(status: string): InvalidState {
  return new InvalidState('project_not_done', 'Troupe pays everyone once the project is done.', {
    details: { status },
  });
}
