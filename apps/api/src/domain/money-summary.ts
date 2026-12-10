import type { Cost } from './costs.js';
import { INCOME_KINDS, type IncomeKind, type LedgerEntryKind } from './ledger.js';
import type { Currency } from './money.js';
import {
  PAID_OUT_STATUSES,
  type Payout,
  type PayoutUnwind,
  type Statement,
  type StatementLine,
  type Transfer,
  UNSENT_STATUSES,
} from './payouts.js';
import type { SettleUp } from './settle-ups.js';
import type { MemberPay, SourceKind } from './terms.js';

/**
 * The money page (#41): what came in from each source, what it cost, what each member has earned,
 * what was sent and what is still held. All of it is worked out from the ledger (#39), the
 * payouts (#40) and the costs (#42–#44) when it is read, never stored.
 */

/** When money moved: at or after `from` and before `to`, each unbounded when null. */
export interface MoneyRange {
  readonly from: Date | null;
  readonly to: Date | null;
}

export const ALL_TIME: MoneyRange = { from: null, to: null };

export function inRange(at: Date, range: MoneyRange): boolean {
  return (
    (range.from === null || at.getTime() >= range.from.getTime()) &&
    (range.to === null || at.getTime() < range.to.getTime())
  );
}

/**
 * Ledger entries of one kind in one currency, added up by what they are about: a payment's by its
 * income's kind, source and the ref code that brought its payer; a share of a cost's or a
 * transfer's by its member.
 */
export interface EntryTotal {
  readonly currency: Currency;
  readonly kind: LedgerEntryKind;
  /** The income the entries belong to: null for Troupe's own movements and costs' money. */
  readonly incomeKind: IncomeKind | null;
  readonly sourceKey: string | null;
  readonly refCode: string | null;
  readonly memberId: string | null;
  readonly cents: number;
  readonly entries: number;
}

/** Orders totals by currency, kind, income kind, source, ref code and member, nulls first. */
export function compareTotals(a: EntryTotal, b: EntryTotal): number {
  const keys = (total: EntryTotal) => [
    total.currency,
    total.kind,
    total.incomeKind ?? '',
    total.sourceKey ?? '',
    total.refCode ?? '',
    total.memberId ?? '',
  ];
  const [left, right] = [keys(a), keys(b)];
  for (let index = 0; index < left.length; index += 1) {
    const [x, y] = [left[index] ?? '', right[index] ?? ''];
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/**
 * Money paid in and what became of it, to the cent the ledger holds: what payers paid, less what
 * Stripe kept, what went back to them and what disputes took.
 */
export interface Flow {
  /** How many payments: one per payer's payment. */
  readonly payments: number;
  readonly grossCents: number;
  /** What Stripe kept: the payments' fees, and those of their refunds and disputes. */
  readonly feeCents: number;
  /** What went back to payers, less refunds that failed. */
  readonly refundedCents: number;
  /** What disputes took, less what they gave back. */
  readonly disputedCents: number;
  /** What is left: the gross less all of the above. */
  readonly netCents: number;
}

export const NO_FLOW: Flow = {
  payments: 0,
  grossCents: 0,
  feeCents: 0,
  refundedCents: 0,
  disputedCents: 0,
  netCents: 0,
};

/** The income of one of the terms' sources (#95). */
export interface SourceMoney extends Flow {
  readonly key: string;
}

export interface IncomeMoney {
  readonly total: Flow;
  /** Pledges (#98), sales (#38) and settle-ups (#100), each as a flow. */
  readonly byKind: Readonly<Record<IncomeKind, Flow>>;
  /** By the source each payment counts under, in the order of the summary's `sources`. */
  readonly bySource: readonly SourceMoney[];
}

/** What a project's campaign (#97) stands at now. */
export interface BackingMoney {
  readonly backers: number;
  /** What standing pledges add up to, those collected included. */
  readonly pledgedCents: number;
}

/** Shared costs (#42–#44). */
export interface CostMoney {
  /** The costs everyone approved that are going ahead, and what they add up to. */
  readonly approved: number;
  readonly approvedCents: number;
  /** Members' shares paid in through Troupe (#43). */
  readonly paidIn: Flow;
  /** What went to the costs' buyers (#44). */
  readonly releasedCents: number;
  /** What payouts sent people to repay their shares of costs (#40). */
  readonly repaidCents: number;
  /** Cost money Troupe holds now: paid in, and neither released nor refunded yet. */
  readonly heldCents: number;
}

/** What the project holds now, and what for. */
export interface HeldMoney {
  /** Everything, as the ledger adds it up. */
  readonly totalCents: number;
  /** Of which, cost money. */
  readonly costsCents: number;
  /** Of which, approved transfers not sent yet (#40): held for a payout account, or on the way. */
  readonly waitingCents: number;
  /** Of which, what the next payout would pay out: its statement's `heldCents`. */
  readonly toPayOutCents: number;
}

/** One person's money in the project, in one currency. */
export interface MemberMoney {
  readonly userId: string;
  /** What the terms in force pay them; null when they aren't in them. */
  readonly pay: MemberPay | null;
  /** Their shares and fixed amounts in paid-out payouts, less what refunds took back since. */
  readonly earnedCents: number;
  /** Their shares of costs repaid by payouts, less what refunds took back since. */
  readonly costsRepaidCents: number;
  /** What Troupe's transfers sent them. */
  readonly sentCents: number;
  /** What came back of those transfers after refunds. */
  readonly reversedCents: number;
  /** Approved and not sent yet. */
  readonly waitingCents: number;
  /** What they owe after refunds Stripe couldn't take back, which their next pay comes off. */
  readonly owedCents: number;
  /** Their shares of costs whose money went to the buyer: theirs included. */
  readonly costsPaidCents: number;
  /** The backers and buyers their link brought (#92), and what those paid. */
  readonly backers: number;
  readonly backedCents: number;
  readonly buyers: number;
  readonly boughtCents: number;
}

export interface CurrencyMoney {
  readonly currency: Currency;
  readonly income: IncomeMoney;
  /** Null when the campaign takes pledges in another currency, or there is none. */
  readonly backing: BackingMoney | null;
  readonly costs: CostMoney;
  readonly held: HeldMoney;
  /** What payouts paid out of shares and fixed amounts, less refunds since: everyone's earnings. */
  readonly paidOutCents: number;
  /** Payouts proposed in the range, newest first. */
  readonly payouts: readonly Payout[];
  /**
   * What a payout would pay now, in the agreed order; null with nothing to pay out, or while a
   * payout waits for approval, which `payouts` has.
   */
  readonly preview: Statement | null;
  readonly members: readonly MemberMoney[];
  /** What receivers declared of settled-up sources (#100), month by month. */
  readonly settleUps: readonly SettleUpMonth[];
}

/**
 * What a settled-up source's receiver declared for one month, and what of it they paid in
 * (#100): their declarations not cancelled, made in the range.
 */
export interface SettleUpMonth {
  readonly sourceKey: string;
  /** `YYYY-MM`. */
  readonly month: string;
  /** Who declared: the source's receiver when they did. */
  readonly userId: string;
  readonly declarations: number;
  readonly declaredCents: number;
  /** Of it, what was paid in by the end of the range. */
  readonly paidCents: number;
}

/** One of the sources income counts under, as the terms name it. */
export interface MoneySource {
  readonly key: string;
  readonly label: string;
  /** Null for a key no version of the terms names. */
  readonly kind: SourceKind | null;
}

export interface MoneySummary {
  readonly projectId: string;
  readonly range: MoneyRange;
  /** The sources of the terms in force, then any other that income counts under. */
  readonly sources: readonly MoneySource[];
  /** The terms' currency first, then the others any money moved in. */
  readonly currencies: readonly CurrencyMoney[];
}

const FEE_KINDS: ReadonlySet<LedgerEntryKind> = new Set(['fee', 'refund_fee', 'dispute_fee']);
const REFUND_KINDS: ReadonlySet<LedgerEntryKind> = new Set(['refund', 'refund_reversal']);
const DISPUTE_KINDS: ReadonlySet<LedgerEntryKind> = new Set(['dispute', 'dispute_reversal']);
/** Troupe's own movements of payouts' money (#40). */
const PAYOUT_KINDS: ReadonlySet<LedgerEntryKind> = new Set([
  'transfer',
  'transfer_reversal',
  'cost_repaid',
]);

/** Adds up payments' entries: `payment` is the kind that pays in, `income` or a cost's share. */
export function flowOf(totals: readonly EntryTotal[], payment: LedgerEntryKind): Flow {
  let { payments, grossCents, feeCents, refundedCents, disputedCents, netCents } = NO_FLOW;
  for (const total of totals) {
    netCents += total.cents;
    if (total.kind === payment) {
      payments += total.entries;
      grossCents += total.cents;
    } else if (FEE_KINDS.has(total.kind)) feeCents -= total.cents;
    else if (REFUND_KINDS.has(total.kind)) refundedCents -= total.cents;
    else if (DISPUTE_KINDS.has(total.kind)) disputedCents -= total.cents;
  }
  return { payments, grossCents, feeCents, refundedCents, disputedCents, netCents };
}

/** The entries of payments of income, by their income. */
function incomeTotals(totals: readonly EntryTotal[]): EntryTotal[] {
  return totals.filter((total) => total.incomeKind !== null);
}

/** The entries of members' shares of costs: paid in, refunded or released (#43, #44). */
function costTotals(totals: readonly EntryTotal[]): EntryTotal[] {
  return totals.filter((total) => total.incomeKind === null && !PAYOUT_KINDS.has(total.kind));
}

/** What entries of `kind` took out, as a positive amount. */
function out(totals: readonly EntryTotal[], kind: LedgerEntryKind): number {
  return totals.reduce((cents, total) => cents - (total.kind === kind ? total.cents : 0), 0);
}

/** Income in one currency: in all, by kind and by source, each source of `sources` listed. */
export function incomeMoney(
  totals: readonly EntryTotal[],
  sources: readonly Pick<MoneySource, 'key'>[],
): IncomeMoney {
  const income = incomeTotals(totals);
  const byKind = Object.fromEntries(
    INCOME_KINDS.map((kind) => [
      kind,
      flowOf(
        income.filter((total) => total.incomeKind === kind),
        'income',
      ),
    ]),
  ) as Record<IncomeKind, Flow>;
  return {
    total: flowOf(income, 'income'),
    byKind,
    bySource: sources.map(({ key }) => ({
      key,
      ...flowOf(
        income.filter((total) => total.sourceKey === key),
        'income',
      ),
    })),
  };
}

/** The keys income counts under that `known` lacks, in order. */
export function unknownSources(
  totals: readonly EntryTotal[],
  known: readonly Pick<MoneySource, 'key'>[],
): string[] {
  const keys = new Set(known.map(({ key }) => key));
  const more: string[] = [];
  for (const { sourceKey } of incomeTotals(totals)) {
    if (sourceKey === null || keys.has(sourceKey)) continue;
    keys.add(sourceKey);
    more.push(sourceKey);
  }
  return more.sort();
}

/** The statuses of a cost everyone approved that is going ahead. */
const GOING_AHEAD: ReadonlySet<Cost['status']> = new Set([
  'approved',
  'funding',
  'funded',
  'released',
  'completed',
]);

/** Shared costs in one currency: those approved in the range, and the money they moved in it. */
export function costMoney(
  totals: readonly EntryTotal[],
  costs: readonly Pick<Cost, 'status' | 'totalCents' | 'decidedAt'>[],
  range: MoneyRange,
  heldCents: number,
): CostMoney {
  const approved = costs.filter(
    (cost) =>
      GOING_AHEAD.has(cost.status) && cost.decidedAt !== null && inRange(cost.decidedAt, range),
  );
  const ofCosts = costTotals(totals);
  return {
    approved: approved.length,
    approvedCents: approved.reduce((cents, cost) => cents + cost.totalCents, 0),
    paidIn: flowOf(
      ofCosts.filter((total) => total.kind !== 'cost_release'),
      'cost_contribution',
    ),
    releasedCents: out(ofCosts, 'cost_release'),
    repaidCents: out(totals, 'cost_repaid'),
    heldCents,
  };
}

/** What a payout's statement paid out: its lines but those it held back. */
export function paidOutOf(statement: Pick<Statement, 'lines'>): number {
  return statement.lines.reduce(
    (cents, line) => cents + (line.kind === 'held' ? 0 : line.cents),
    0,
  );
}

/** What one person got of payouts: their earnings, and their shares of costs repaid. */
interface PayoutPart {
  earned: number;
  costsRepaid: number;
}

/**
 * What each person's lines in payouts approved in the range paid them, less what refunds took back
 * of their lines in the range (#40): shares and fixed amounts as earnings, and their shares of costs
 * repaid apart. Unwinds of payouts approved before the range come off too, so a range's earnings
 * can be less than nothing. Over all time, they are the lines as they stand now.
 */
export function payoutParts(
  payouts: readonly Pick<Payout, 'id' | 'status' | 'statement' | 'approvedAt'>[],
  unwinds: readonly Pick<PayoutUnwind, 'payoutId' | 'lines' | 'createdAt'>[],
  range: MoneyRange,
): Map<string, PayoutPart> {
  const parts = new Map<string, PayoutPart>();
  const add = (line: StatementLine | undefined, cents: number) => {
    if (line === undefined || line.kind === 'held') return;
    const part = parts.get(line.userId) ?? { earned: 0, costsRepaid: 0 };
    if (line.kind === 'cost_repaid') part.costsRepaid += cents;
    else part.earned += cents;
    parts.set(line.userId, part);
  };
  const paid = payouts.filter((payout) => PAID_OUT_STATUSES.includes(payout.status));
  for (const payout of paid) {
    if (payout.approvedAt === null || !inRange(payout.approvedAt, range)) continue;
    for (const line of payout.statement.lines) add(line, line.cents);
  }
  const byId = new Map(paid.map((payout) => [payout.id, payout]));
  for (const unwind of unwinds) {
    const payout = byId.get(unwind.payoutId);
    if (payout === undefined || !inRange(unwind.createdAt, range)) continue;
    for (const { index, cents } of unwind.lines) add(payout.statement.lines[index], -cents);
  }
  return parts;
}

/** A person's figures from the ledger: what was sent them, what came back, what their link brought. */
interface LedgerPart {
  sent: number;
  reversed: number;
  backers: number;
  backed: number;
  buyers: number;
  bought: number;
}

function ledgerParts(
  totals: readonly EntryTotal[],
  byRefCode: ReadonlyMap<string, string>,
): Map<string, LedgerPart> {
  const parts = new Map<string, LedgerPart>();
  const part = (userId: string): LedgerPart => {
    const found = parts.get(userId);
    if (found !== undefined) return found;
    const fresh = { sent: 0, reversed: 0, backers: 0, backed: 0, buyers: 0, bought: 0 };
    parts.set(userId, fresh);
    return fresh;
  };
  for (const total of totals) {
    if (total.memberId !== null && (total.kind === 'transfer' || total.kind === 'cost_repaid')) {
      part(total.memberId).sent -= total.cents;
    } else if (total.memberId !== null && total.kind === 'transfer_reversal') {
      part(total.memberId).reversed += total.cents;
    } else if (total.kind === 'income' && total.refCode !== null) {
      const userId = byRefCode.get(total.refCode);
      if (userId === undefined) continue;
      if (total.incomeKind === 'pledge') {
        part(userId).backers += total.entries;
        part(userId).backed += total.cents;
      } else if (total.incomeKind === 'sale') {
        part(userId).buyers += total.entries;
        part(userId).bought += total.cents;
      }
    }
  }
  return parts;
}

/** Everything the money page needs to work out one currency's members. */
export interface MembersInput {
  readonly totals: readonly EntryTotal[];
  readonly payouts: readonly Pick<Payout, 'id' | 'status' | 'statement' | 'approvedAt'>[];
  readonly unwinds: readonly Pick<PayoutUnwind, 'payoutId' | 'lines' | 'createdAt'>[];
  readonly transfers: readonly Pick<Transfer, 'userId' | 'status' | 'amountCents'>[];
  /** What each person owes now (`carriedBalances`). */
  readonly owed: ReadonlyMap<string, number>;
  /** Costs whose money went to their buyer, with when. */
  readonly released: readonly Pick<Cost, 'shares' | 'releasedAt'>[];
  /** Each person's ref code, to credit their link. */
  readonly byRefCode: ReadonlyMap<string, string>;
  /** What the terms in force pay each person in them. */
  readonly pay: ReadonlyMap<string, MemberPay>;
  /** Who works in the project now, in the order they joined: listed even with nothing. */
  readonly current: readonly string[];
  readonly range: MoneyRange;
}

/**
 * Each person's money in one currency: everyone who works in the project now, in the order they
 * joined, then anyone else money moved for, such as someone who left, by id.
 */
export function membersMoney(input: MembersInput): MemberMoney[] {
  const payouts = payoutParts(input.payouts, input.unwinds, input.range);
  const ledger = ledgerParts(input.totals, input.byRefCode);
  const waiting = new Map<string, number>();
  for (const { userId, status, amountCents } of input.transfers) {
    if (UNSENT_STATUSES.includes(status)) {
      waiting.set(userId, (waiting.get(userId) ?? 0) + amountCents);
    }
  }
  const costsPaid = new Map<string, number>();
  for (const cost of input.released) {
    if (cost.releasedAt === null || !inRange(cost.releasedAt, input.range)) continue;
    for (const { userId, amountCents } of cost.shares) {
      costsPaid.set(userId, (costsPaid.get(userId) ?? 0) + amountCents);
    }
  }
  const rows = new Map<string, MemberMoney>();
  const people = [
    ...input.current,
    ...[
      ...new Set([
        ...payouts.keys(),
        ...ledger.keys(),
        ...waiting.keys(),
        ...input.owed.keys(),
        ...costsPaid.keys(),
      ]),
    ]
      .filter((userId) => !input.current.includes(userId))
      .sort(),
  ];
  for (const userId of people) {
    if (rows.has(userId)) continue;
    const fromPayouts = payouts.get(userId);
    const fromLedger = ledger.get(userId);
    const row: MemberMoney = {
      userId,
      pay: input.pay.get(userId) ?? null,
      earnedCents: fromPayouts?.earned ?? 0,
      costsRepaidCents: fromPayouts?.costsRepaid ?? 0,
      sentCents: fromLedger?.sent ?? 0,
      reversedCents: fromLedger?.reversed ?? 0,
      waitingCents: waiting.get(userId) ?? 0,
      owedCents: input.owed.get(userId) ?? 0,
      costsPaidCents: costsPaid.get(userId) ?? 0,
      backers: fromLedger?.backers ?? 0,
      backedCents: fromLedger?.backed ?? 0,
      buyers: fromLedger?.buyers ?? 0,
      boughtCents: fromLedger?.bought ?? 0,
    };
    if (!input.current.includes(userId) && !hasMoney(row)) continue;
    rows.set(userId, row);
  }
  return [...rows.values()];
}

function hasMoney(row: MemberMoney): boolean {
  return (
    row.earnedCents !== 0 ||
    row.costsRepaidCents !== 0 ||
    row.sentCents !== 0 ||
    row.reversedCents !== 0 ||
    row.waitingCents !== 0 ||
    row.owedCents !== 0 ||
    row.costsPaidCents !== 0 ||
    row.backers !== 0 ||
    row.buyers !== 0
  );
}

/**
 * Settle-ups in one currency, by source, month and who declared them: sources in the order of
 * `sources`, then any other by key, each month oldest first. Cancelled ones count nowhere.
 */
export function settleUpMonths(
  settleUps: readonly Pick<
    SettleUp,
    'sourceKey' | 'month' | 'declaredBy' | 'amountCents' | 'status' | 'declaredAt' | 'paidAt'
  >[],
  sources: readonly Pick<MoneySource, 'key'>[],
  range: MoneyRange,
): SettleUpMonth[] {
  const rows = new Map<string, SettleUpMonth>();
  for (const settleUp of settleUps) {
    if (settleUp.status === 'cancelled' || !inRange(settleUp.declaredAt, range)) continue;
    const { sourceKey, month, declaredBy: userId, amountCents } = settleUp;
    const paid = settleUp.paidAt !== null && (range.to === null || settleUp.paidAt < range.to);
    const id = JSON.stringify([sourceKey, month, userId]);
    const row = rows.get(id) ?? {
      sourceKey,
      month,
      userId,
      declarations: 0,
      declaredCents: 0,
      paidCents: 0,
    };
    rows.set(id, {
      ...row,
      declarations: row.declarations + 1,
      declaredCents: row.declaredCents + amountCents,
      paidCents: row.paidCents + (paid ? amountCents : 0),
    });
  }
  const order = new Map(sources.map(({ key }, index) => [key, index]));
  const rank = (key: string) => order.get(key) ?? sources.length;
  return [...rows.values()].sort(
    (a, b) =>
      rank(a.sourceKey) - rank(b.sourceKey) ||
      compareText(a.sourceKey, b.sourceKey) ||
      compareText(a.month, b.month) ||
      compareText(a.userId, b.userId),
  );
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Cents as a decimal amount of their currency, exactly: every supported currency has two places. */
export function formatCents(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const whole = Math.abs(cents);
  return `${sign}${String(Math.floor(whole / 100))}.${String(whole % 100).padStart(2, '0')}`;
}

/**
 * Text that starts with one of these is a formula to a spreadsheet, which could run it or send
 * data away when the file is opened: an apostrophe in front keeps it text.
 */
const FORMULA_STARTS = ['=', '+', '-', '@', '\t', '\r'];

/** One cell of text, safe from formulas, and quoted when it needs to be (RFC 4180). */
export function csvText(text: string): string {
  const safe = FORMULA_STARTS.some((start) => text.startsWith(start)) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** A person as the CSV names them. */
export interface CsvPerson {
  readonly displayName: string;
  readonly handle: string | null;
}

/** What a member is paid, in words: `30%`, `500.00 fixed` or `credit`. */
export function payInWords(pay: MemberPay | null): string {
  if (pay === null) return '';
  if (pay.kind === 'credit') return 'credit';
  if (pay.kind === 'fixed') return `${formatCents(pay.cents)} fixed`;
  const whole = Math.floor(pay.bps / 100);
  const rest = pay.bps % 100;
  return rest === 0 ? `${String(whole)}%` : `${String(whole)}.${String(rest).padStart(2, '0')}%`;
}

const INCOME_KIND_NAMES: Readonly<Record<IncomeKind, string>> = {
  pledge: 'Backing',
  sale: 'Sales',
  settle_up: 'Settle-ups',
};

/**
 * The money page as a CSV file, a row per figure: its currency, section, what it is about, whose
 * it is, which figure, and its value. Amounts are in the currency's units, such as `1030.00`.
 * Every text, whoever wrote it, is safe from formulas (`csvText`); amounts and counts are
 * Troupe's own numbers.
 */
export function moneyCsv(summary: MoneySummary, people: ReadonlyMap<string, CsvPerson>): string {
  const lines = ['currency,section,item,person,handle,metric,value'];
  const row = (
    currency: Currency,
    section: string,
    item: string,
    person: string | null,
    metric: string,
    value: number | string,
    amount = true,
  ) => {
    const who = person === null ? null : people.get(person);
    const shown =
      typeof value === 'string' ? csvText(value) : amount ? formatCents(value) : String(value);
    lines.push(
      [
        currency,
        section,
        csvText(item),
        csvText(who?.displayName ?? person ?? ''),
        csvText(who?.handle ?? ''),
        metric,
        shown,
      ].join(','),
    );
  };
  const flow = (currency: Currency, section: string, item: string, of: Flow) => {
    row(currency, section, item, null, 'payments', of.payments, false);
    row(currency, section, item, null, 'gross', of.grossCents);
    row(currency, section, item, null, 'fees', of.feeCents);
    row(currency, section, item, null, 'refunded', of.refundedCents);
    row(currency, section, item, null, 'disputed', of.disputedCents);
    row(currency, section, item, null, 'net', of.netCents);
  };
  const labels = new Map(summary.sources.map(({ key, label }) => [key, label]));
  for (const money of summary.currencies) {
    const { currency } = money;
    flow(currency, 'income', 'All income', money.income.total);
    for (const kind of INCOME_KINDS) {
      flow(currency, 'income', INCOME_KIND_NAMES[kind], money.income.byKind[kind]);
    }
    for (const source of money.income.bySource) {
      flow(currency, 'source', labels.get(source.key) ?? source.key, source);
    }
    if (money.backing !== null) {
      row(currency, 'backing', 'Standing pledges', null, 'backers', money.backing.backers, false);
      row(currency, 'backing', 'Standing pledges', null, 'pledged', money.backing.pledgedCents);
    }
    const { costs, held } = money;
    row(currency, 'costs', 'Approved', null, 'costs', costs.approved, false);
    row(currency, 'costs', 'Approved', null, 'total', costs.approvedCents);
    flow(currency, 'costs', 'Shares paid in', costs.paidIn);
    row(currency, 'costs', 'Released to buyers', null, 'total', costs.releasedCents);
    row(currency, 'costs', 'Repaid by payouts', null, 'total', costs.repaidCents);
    row(currency, 'costs', 'Held', null, 'total', costs.heldCents);
    row(currency, 'held', 'Held now', null, 'total', held.totalCents);
    row(currency, 'held', 'Held now', null, 'costs', held.costsCents);
    row(currency, 'held', 'Held now', null, 'waiting', held.waitingCents);
    row(currency, 'held', 'Held now', null, 'to_pay_out', held.toPayOutCents);
    row(currency, 'payouts', 'Paid out', null, 'total', money.paidOutCents);
    for (const payout of money.payouts) {
      const item = `Payout ${String(payout.number)}`;
      row(currency, 'payouts', item, null, 'status', payout.status);
      row(currency, 'payouts', item, null, 'held', payout.statement.heldCents);
      row(currency, 'payouts', item, null, 'paid_out', paidOutOf(payout.statement));
    }
    if (money.preview !== null) {
      row(currency, 'preview', 'Next payout', null, 'held', money.preview.heldCents);
      for (const payee of money.preview.payees) {
        row(currency, 'preview', 'Next payout', payee.userId, 'gross', payee.grossCents);
        row(currency, 'preview', 'Next payout', payee.userId, 'recovered', payee.recoveredCents);
        row(currency, 'preview', 'Next payout', payee.userId, 'transfer', payee.transferCents);
      }
    }
    for (const member of money.members) {
      const { userId } = member;
      row(currency, 'members', 'Member', userId, 'pay', payInWords(member.pay));
      row(currency, 'members', 'Member', userId, 'earned', member.earnedCents);
      row(currency, 'members', 'Member', userId, 'costs_repaid', member.costsRepaidCents);
      row(currency, 'members', 'Member', userId, 'sent', member.sentCents);
      row(currency, 'members', 'Member', userId, 'reversed', member.reversedCents);
      row(currency, 'members', 'Member', userId, 'waiting', member.waitingCents);
      row(currency, 'members', 'Member', userId, 'owed', member.owedCents);
      row(currency, 'members', 'Member', userId, 'costs_paid', member.costsPaidCents);
      row(currency, 'members', 'Member', userId, 'backers', member.backers, false);
      row(currency, 'members', 'Member', userId, 'backed', member.backedCents);
      row(currency, 'members', 'Member', userId, 'buyers', member.buyers, false);
      row(currency, 'members', 'Member', userId, 'bought', member.boughtCents);
    }
    for (const settled of money.settleUps) {
      const item = `${labels.get(settled.sourceKey) ?? settled.sourceKey} (${settled.month})`;
      const { userId } = settled;
      row(currency, 'settle_ups', item, userId, 'declarations', settled.declarations, false);
      row(currency, 'settle_ups', item, userId, 'declared', settled.declaredCents);
      row(currency, 'settle_ups', item, userId, 'paid', settled.paidCents);
    }
  }
  return `${lines.join('\r\n')}\r\n`;
}
