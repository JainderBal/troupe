import { allocate } from './allocation.js';
import { Conflict, type FieldError, InvalidState, NotFound, Validation } from './errors.js';
import type { Currency } from './money.js';
import { Split, TOTAL_BPS } from './split.js';
import { cleanLine, cleanText, textLength } from './text.js';

/**
 * Shared costs (#42). Some work costs money: a venue, gear, travel. Whoever created a task
 * proposes what it costs and how everyone who works in the project splits it, one of them
 * covering it all if they like; any of them answers with a new version; and the cost is approved
 * only once all of them approved the same version, by hand. Nobody pays before that: then Troupe
 * asks each of them for their share (`funding`) until all of it is paid (`funded`, #43).
 * Backers' money is never spent on costs: members pay them, and the terms say whether they are
 * repaid first when the project pays out (#95, #40).
 */
export const COST_STATUSES = [
  'open',
  'approved',
  'funding',
  'funded',
  'declined',
  'cancelled',
] as const;
export type CostStatus = (typeof COST_STATUSES)[number];

/** A cost whose money isn't released yet (#44): it can still be cancelled. */
export const UNRELEASED_COST_STATUSES: readonly CostStatus[] = [
  'open',
  'approved',
  'funding',
  'funded',
];

/** Why Troupe cancelled a cost: the team it asked changed, or the project ended. */
export const COST_LAPSE_REASONS = [
  'member_joined',
  'member_left',
  'project_completed',
  'project_cancelled',
] as const;
export type CostLapseReason = (typeof COST_LAPSE_REASONS)[number];

export const MAX_COST_PURPOSE_LENGTH = 200;
export const MAX_COST_REASON_LENGTH = 1_000;
/** The least a cost is: a unit of its currency. */
export const MIN_COST_CENTS = 100;
/** The most a cost is, unless the deployment sets `COST_MAX_CENTS`: 10,000 units. */
export const DEFAULT_COST_MAX_CENTS = 1_000_000;

const DAY_MS = 24 * 60 * 60_000;
/** Members have at least a day, and at most 60, to pay their shares (#43). */
export const MIN_COST_DEADLINE_MS = DAY_MS;
export const MAX_COST_DEADLINE_MS = 60 * DAY_MS;

/** What one member pays of a cost: zero for a member who pays none of it. */
export interface CostShare {
  readonly userId: string;
  readonly amountCents: number;
}

/** A member's approval of a version, given by hand. */
export interface CostApproval {
  readonly userId: string;
  readonly at: Date;
}

/** What a version of a cost proposes. */
export interface CostTerms {
  /** What the money is for, on one line. */
  readonly purpose: string;
  readonly totalCents: number;
  /** By when every share has to be paid (#43). */
  readonly deadline: Date;
  /** The member who pays the vendor, and receives the money members paid (#44). */
  readonly buyerId: string;
  /** Whether the buyer shows a receipt once the money is released (#44). */
  readonly receiptRequired: boolean;
  /** One per owner and member, in the order they joined, adding up to the total. */
  readonly shares: readonly CostShare[];
}

export interface Cost extends CostTerms {
  readonly id: string;
  readonly projectId: string;
  /** The task whose work it pays for; null once that task is deleted. */
  readonly taskId: string | null;
  /** Whoever created the task, who proposed the cost. */
  readonly proposedBy: string;
  /** The currency of the agreement in force when it was proposed. */
  readonly currency: Currency;
  /** 1, then one more with each counter-offer, which every approval names. */
  readonly version: number;
  /** Who proposed this version: the proposer, or whoever countered it. */
  readonly versionBy: string;
  /** Who approved this version, in order: whoever proposed it first. */
  readonly approvals: readonly CostApproval[];
  readonly status: CostStatus;
  /**
   * Who ended it: the last to approve, whoever declined, or whoever cancelled it. Null while it is
   * open, and when Troupe cancelled it.
   */
  readonly decidedBy: string | null;
  /** When it was approved, declined or cancelled. */
  readonly decidedAt: Date | null;
  /** Why, as whoever declined or cancelled it wrote it. */
  readonly reason: string | null;
  readonly lapseReason: CostLapseReason | null;
  /** When the last share was paid, or the cost was approved with nobody else owing (#43). */
  readonly fundedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** One member's share as given: an amount, or basis points of the total. */
export interface CostShareInput {
  readonly userId: string;
  readonly amountCents?: number;
  readonly bps?: number;
}

export interface CostInput {
  readonly purpose: string;
  readonly totalCents: number;
  readonly deadline: Date;
  /** Whoever proposes this version when left out. */
  readonly buyerId?: string;
  /** True when left out. */
  readonly receiptRequired?: boolean;
  readonly shares: readonly CostShareInput[];
}

/** A counter-offer: the version it answers, and what it changes; the rest stays as it was. */
export interface CostCounterInput {
  readonly basedOnVersion: number;
  readonly purpose?: string;
  readonly totalCents?: number;
  readonly deadline?: Date;
  readonly buyerId?: string;
  readonly receiptRequired?: boolean;
  /** Every share again, when any changes. */
  readonly shares?: readonly CostShareInput[];
}

export interface CostRules {
  readonly now: Date;
  /** The most a cost is: `COST_MAX_CENTS`. */
  readonly maxCents: number;
  /** Everyone who works in the project, owners and members, in the order they joined. */
  readonly memberIds: readonly string[];
  /** Who proposes this version, the buyer unless another is named. */
  readonly by: string;
}

export function costNotFound(): NotFound {
  return new NotFound('cost_not_found', 'There is no such cost in this project.');
}

function costNotOpen(): InvalidState {
  return new InvalidState('cost_not_open', 'This cost is no longer open to approve or change.');
}

/** Cents as whole units, for messages: `10,000`. */
function units(cents: number): string {
  return (cents / 100).toLocaleString('en-US');
}

/**
 * Checks what a version proposes, every rule at once: the purpose, a total from a unit of the
 * currency to `maxCents`, a deadline 1 to 60 days away, a buyer who works in the project, and one
 * share for each owner and member, all amounts or all basis points, adding up to the total. Basis
 * points become amounts with `allocate`, so they add up to the total to the cent.
 *
 * @throws Validation `cost_invalid`
 */
export function parseCost(input: CostInput, rules: CostRules): CostTerms {
  const errors: FieldError[] = [];
  const purpose = cleanLine(input.purpose);
  if (purpose.length === 0) {
    errors.push({ path: 'purpose', code: 'purpose_empty', message: 'Say what the cost is for.' });
  } else if (textLength(purpose) > MAX_COST_PURPOSE_LENGTH) {
    errors.push({
      path: 'purpose',
      code: 'purpose_too_long',
      message: `A purpose has at most ${MAX_COST_PURPOSE_LENGTH} characters.`,
    });
  }
  const totalValid =
    Number.isInteger(input.totalCents) &&
    input.totalCents >= MIN_COST_CENTS &&
    input.totalCents <= rules.maxCents;
  if (!totalValid) {
    errors.push({
      path: 'totalCents',
      code: 'total_invalid',
      message: `A cost is from ${units(MIN_COST_CENTS)} to ${units(rules.maxCents)} units of the currency, in whole cents.`,
    });
  }
  const deadline = input.deadline.getTime();
  const now = rules.now.getTime();
  if (Number.isNaN(deadline) || deadline < now + MIN_COST_DEADLINE_MS) {
    errors.push({
      path: 'deadline',
      code: 'deadline_too_soon',
      message: 'The deadline to pay is at least a day away.',
    });
  } else if (deadline > now + MAX_COST_DEADLINE_MS) {
    errors.push({
      path: 'deadline',
      code: 'deadline_too_late',
      message: 'The deadline to pay is at most 60 days away.',
    });
  }
  const buyerId = input.buyerId ?? rules.by;
  if (!rules.memberIds.includes(buyerId)) {
    errors.push({
      path: 'buyerId',
      code: 'buyer_not_member',
      message: 'The buyer is an owner or member of the project.',
    });
  }
  const shares = parseShares(input.shares, totalValid ? input.totalCents : null, rules, errors);
  if (errors.length > 0) {
    const message = errors.length === 1 ? errors[0]!.message : 'Some cost fields are not valid.';
    throw new Validation('cost_invalid', message, errors);
  }
  return {
    purpose,
    totalCents: input.totalCents,
    deadline: input.deadline,
    buyerId,
    receiptRequired: input.receiptRequired ?? true,
    shares,
  };
}

/** The shares in the order members joined, or none when they break a rule. */
function parseShares(
  input: readonly CostShareInput[],
  totalCents: number | null,
  rules: CostRules,
  errors: FieldError[],
): CostShare[] {
  const before = errors.length;
  const given = new Map<string, CostShareInput>();
  input.forEach((share, index) => {
    const at = `shares.${index}`;
    if (!rules.memberIds.includes(share.userId)) {
      errors.push({
        path: `${at}.userId`,
        code: 'share_not_member',
        message: 'Shares are for the owners and members of the project.',
      });
    } else if (given.has(share.userId)) {
      errors.push({
        path: `${at}.userId`,
        code: 'share_repeated',
        message: 'Each member has one share.',
      });
    }
    given.set(share.userId, share);
    if ((share.amountCents === undefined) === (share.bps === undefined)) {
      errors.push({
        path: at,
        code: 'share_amount_or_bps',
        message: 'Give each share as an amount or as basis points.',
      });
    } else if (share.amountCents !== undefined && !isCents(share.amountCents)) {
      errors.push({
        path: `${at}.amountCents`,
        code: 'share_invalid',
        message: 'A share is zero or more, in whole cents.',
      });
    } else if (share.bps !== undefined && !isBps(share.bps)) {
      errors.push({
        path: `${at}.bps`,
        code: 'share_invalid',
        message: `A share is 0 to ${TOTAL_BPS} basis points.`,
      });
    }
  });
  if (errors.length > before) return [];
  if (rules.memberIds.some((userId) => !given.has(userId))) {
    errors.push({
      path: 'shares',
      code: 'shares_incomplete',
      message: 'Give every owner and member a share: zero for anyone who pays none of it.',
    });
    return [];
  }
  const ordered = rules.memberIds.map((userId) => given.get(userId)!);
  const byAmount = ordered.filter((share) => share.amountCents !== undefined).length;
  if (byAmount !== 0 && byAmount !== ordered.length) {
    errors.push({
      path: 'shares',
      code: 'shares_mixed',
      message: 'Give every share as an amount, or every share as basis points.',
    });
    return [];
  }
  if (byAmount > 0) {
    const sum = ordered.reduce((total, share) => total + share.amountCents!, 0);
    if (totalCents !== null && sum !== totalCents) {
      errors.push({
        path: 'shares',
        code: 'shares_not_total',
        message: 'The shares add up to the total.',
      });
    }
    return ordered.map(({ userId, amountCents }) => ({ userId, amountCents: amountCents! }));
  }
  const bps = ordered.reduce((total, share) => total + share.bps!, 0);
  if (bps !== TOTAL_BPS) {
    errors.push({
      path: 'shares',
      code: 'shares_not_total',
      message: `The shares add up to ${TOTAL_BPS} basis points.`,
    });
    return [];
  }
  if (totalCents === null) return [];
  const split = Split.of(ordered.map(({ userId, bps: points }) => ({ key: userId, bps: points! })));
  return allocate(totalCents, split).map(({ key, amountCents }) => ({ userId: key, amountCents }));
}

function isCents(value: number): boolean {
  return Number.isInteger(value) && value >= 0;
}

function isBps(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= TOTAL_BPS;
}

/**
 * Why someone declines or cancels a cost, cleaned.
 *
 * @throws Validation `cost_reason_invalid`: `reason_empty` or `reason_too_long`
 */
export function checkCostReason(reason: string): string {
  const text = cleanText(reason);
  const invalid = (code: string, message: string) =>
    new Validation('cost_reason_invalid', message, [{ path: 'reason', code, message }]);
  if (text.length === 0) throw invalid('reason_empty', 'Say why.');
  if (textLength(text) > MAX_COST_REASON_LENGTH) {
    throw invalid('reason_too_long', `A reason has at most ${MAX_COST_REASON_LENGTH} characters.`);
  }
  return text;
}

/** A new cost, version 1, open, approved by whoever proposed it. */
export function newCost(input: {
  readonly id: string;
  readonly projectId: string;
  readonly taskId: string;
  readonly proposedBy: string;
  readonly currency: Currency;
  readonly terms: CostTerms;
  readonly now: Date;
}): Cost {
  return {
    ...input.terms,
    id: input.id,
    projectId: input.projectId,
    taskId: input.taskId,
    proposedBy: input.proposedBy,
    currency: input.currency,
    version: 1,
    versionBy: input.proposedBy,
    approvals: [{ userId: input.proposedBy, at: input.now }],
    status: 'open',
    decidedBy: null,
    decidedAt: null,
    reason: null,
    lapseReason: null,
    fundedAt: null,
    createdAt: input.now,
    updatedAt: input.now,
  };
}

/**
 * Checks that `version` is the open cost's own: one superseded by a counter-offer, or one it never
 * had, is a conflict, so nobody answers what they didn't read.
 *
 * @throws InvalidState `cost_not_open`; Conflict `cost_version_superseded`
 */
function assertCurrent(cost: Cost, version: number): void {
  if (cost.status !== 'open') throw costNotOpen();
  if (version !== cost.version) {
    throw new Conflict(
      'cost_version_superseded',
      `This cost is at version ${cost.version} now: read it again before you answer.`,
      { details: { version: cost.version } },
    );
  }
}

/** Whether two versions propose the same. */
function sameTerms(a: CostTerms, b: CostTerms): boolean {
  return (
    a.purpose === b.purpose &&
    a.totalCents === b.totalCents &&
    a.deadline.getTime() === b.deadline.getTime() &&
    a.buyerId === b.buyerId &&
    a.receiptRequired === b.receiptRequired &&
    a.shares.length === b.shares.length &&
    a.shares.every(
      (share, index) =>
        share.userId === b.shares[index]!.userId &&
        share.amountCents === b.shares[index]!.amountCents,
    )
  );
}

/**
 * A counter-offer: the next version, with what `input` changes and the rest as it was, checked
 * again as a whole, proposed by `rules.by` and approved by them alone, as every approval of the
 * version before was for what that version said.
 *
 * @throws InvalidState `cost_not_open`; Conflict `cost_version_superseded`
 * @throws Validation `cost_invalid`, with `counter_unchanged` when it changes nothing
 */
export function counteredCost(cost: Cost, input: CostCounterInput, rules: CostRules): Cost {
  assertCurrent(cost, input.basedOnVersion);
  const terms = parseCost(
    {
      purpose: input.purpose ?? cost.purpose,
      totalCents: input.totalCents ?? cost.totalCents,
      deadline: input.deadline ?? cost.deadline,
      buyerId: input.buyerId ?? cost.buyerId,
      receiptRequired: input.receiptRequired ?? cost.receiptRequired,
      shares: input.shares ?? cost.shares,
    },
    rules,
  );
  if (sameTerms(terms, cost)) {
    const message =
      'A counter-offer changes something: the purpose, total, deadline, buyer, receipt or shares.';
    throw new Validation('cost_invalid', message, [
      { path: 'basedOnVersion', code: 'counter_unchanged', message },
    ]);
  }
  return {
    ...cost,
    ...terms,
    version: cost.version + 1,
    versionBy: rules.by,
    approvals: [{ userId: rules.by, at: rules.now }],
    updatedAt: rules.now,
  };
}

/** Whether `userId` approved the cost's version. */
export function hasApprovedCost(cost: Pick<Cost, 'approvals'>, userId: string): boolean {
  return cost.approvals.some((approval) => approval.userId === userId);
}

/**
 * The cost with `userId`'s approval of `version`; null when that changes nothing: they approved
 * it already, or everyone did.
 *
 * @throws InvalidState `cost_not_open`; Conflict `cost_version_superseded`
 */
export function withCostApproval(
  cost: Cost,
  userId: string,
  version: number,
  at: Date,
): Cost | null {
  if (cost.status === 'approved' && version === cost.version) return null;
  assertCurrent(cost, version);
  if (hasApprovedCost(cost, userId)) return null;
  return { ...cost, approvals: [...cost.approvals, { userId, at }], updatedAt: at };
}

/**
 * Who has yet to approve the cost's version, in the order of their shares: everyone with a share
 * approves, those paying none of it too. None once it is no longer open.
 */
export function costAwaiting(cost: Pick<Cost, 'status' | 'shares' | 'approvals'>): string[] {
  if (cost.status !== 'open') return [];
  return cost.shares.map(({ userId }) => userId).filter((userId) => !hasApprovedCost(cost, userId));
}

/** Whether everyone with a share approved the open cost's version. */
export function costUnanimous(cost: Pick<Cost, 'status' | 'shares' | 'approvals'>): boolean {
  return cost.status === 'open' && costAwaiting(cost).length === 0;
}

/**
 * The cost once everyone approved its version, `by` last: its terms stay as they are from now on.
 *
 * @throws InvalidState `cost_not_open`
 */
export function approvedCost(cost: Cost, by: string, at: Date): Cost {
  if (cost.status !== 'open') throw costNotOpen();
  return { ...cost, status: 'approved', decidedBy: by, decidedAt: at, updatedAt: at };
}

/** The approved cost once Troupe asked for the shares (#43). */
export function fundingCost(cost: Cost, at: Date): Cost {
  if (cost.status !== 'approved') {
    throw new Error(`Cost ${cost.id} is ${cost.status}, not approved: it can't ask for shares.`);
  }
  return { ...cost, status: 'funding', updatedAt: at };
}

/** The cost once every share is paid, or approved with nobody but its buyer paying (#43). */
export function fundedCost(cost: Cost, at: Date): Cost {
  if (cost.status !== 'approved' && cost.status !== 'funding') {
    throw new Error(`Cost ${cost.id} is ${cost.status}: it can't be funded.`);
  }
  return { ...cost, status: 'funded', fundedAt: at, updatedAt: at };
}

/**
 * The cost declined by `by`: one decline ends it, even from someone who approved it. Whoever
 * proposed the version changes it with a counter-offer, or cancels it, instead.
 *
 * @throws InvalidState `cost_not_open`; Conflict `cost_version_superseded` or `own_version`
 * @throws Validation `cost_reason_invalid`
 */
export function declinedCost(
  cost: Cost,
  by: string,
  version: number,
  reason: string,
  at: Date,
): Cost {
  assertCurrent(cost, version);
  if (cost.versionBy === by) {
    throw new Conflict(
      'own_version',
      'You proposed this version: change it with a counter-offer, or cancel the cost instead.',
    );
  }
  return {
    ...cost,
    status: 'declined',
    decidedBy: by,
    decidedAt: at,
    reason: checkCostReason(reason),
    updatedAt: at,
  };
}

/** Whether the cost's money is still to be released (#44), so it can be cancelled. */
export function costUnreleased(cost: Pick<Cost, 'status'>): boolean {
  return UNRELEASED_COST_STATUSES.includes(cost.status);
}

function assertUnreleased(cost: Cost): void {
  if (!costUnreleased(cost)) {
    throw new InvalidState('cost_ended', `This cost was ${cost.status} already.`, {
      details: { status: cost.status },
    });
  }
}

/**
 * The cost cancelled by `by`, whoever proposed it or an owner, before its money is released.
 *
 * @throws InvalidState `cost_ended`
 * @throws Validation `cost_reason_invalid`
 */
export function cancelledCost(cost: Cost, by: string, reason: string, at: Date): Cost {
  assertUnreleased(cost);
  return {
    ...cost,
    status: 'cancelled',
    decidedBy: by,
    decidedAt: at,
    reason: checkCostReason(reason),
    updatedAt: at,
  };
}

/**
 * Whether a change cancels the cost. Costs ask the team as it is, so someone joining or leaving
 * the work cancels every cost not yet released (#44 refunds what was paid), and so does the
 * project being cancelled, as nothing more is made. Completing the project cancels only the open
 * ones, which no one can approve any more: approved costs are still paid for and released.
 */
export function costLapses(cost: Pick<Cost, 'status'>, reason: CostLapseReason): boolean {
  return reason === 'project_completed' ? cost.status === 'open' : costUnreleased(cost);
}

/**
 * The cost cancelled by Troupe, because the team it asked changed or the project ended: nobody
 * ended it, even one that everyone had approved.
 *
 * @throws InvalidState `cost_ended`
 */
export function lapsedCost(cost: Cost, lapseReason: CostLapseReason, at: Date): Cost {
  assertUnreleased(cost);
  return {
    ...cost,
    status: 'cancelled',
    decidedBy: null,
    decidedAt: at,
    reason: null,
    lapseReason,
    updatedAt: at,
  };
}
