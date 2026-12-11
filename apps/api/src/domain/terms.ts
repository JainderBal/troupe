import { type FieldError, InvalidState, Validation } from './errors.js';
import { type Currency, isCurrency, MAX_ABS_CENTS, SUPPORTED_CURRENCIES } from './money.js';
import type { Pay as RolePay } from './roles.js';
import { isBasisPoints, TOTAL_BPS } from './split.js';
import { cleanLine, cleanText, textLength } from './text.js';

/**
 * Terms (#16): what the creators agree on before work starts — the dates, who delivers what, and
 * how the money works (#95): what each member is paid, where the money comes from, and what
 * happens when someone leaves. A member proposes; the others accept, decline, or counter with a
 * new version. When every member has accepted one version, it becomes the agreement (#17).
 *
 * People in terms are user ids: a user has one membership per project, kept after they leave.
 */
export const PROPOSAL_STATUSES = [
  'open',
  'superseded',
  'accepted',
  'declined',
  'withdrawn',
  'cancelled',
] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];
export type ClosedStatus = Exclude<ProposalStatus, 'open'>;

export const MAX_DELIVERABLES = 50;
export const MAX_DELIVERABLE_LENGTH = 500;
export const MAX_QUANTITY = 1_000;
export const MAX_TERMS_NOTES_LENGTH = 5_000;
export const MAX_SOURCES = 20;
export const MAX_SOURCE_LABEL_LENGTH = 120;
/** The smallest fixed amount terms pay: one unit of their currency, in cents (ADR 0002). */
export const MIN_FIXED_CENTS = 100;

export const PAY_LINE_KINDS = ['share', 'fixed', 'credit'] as const;
export type PayLineKind = (typeof PAY_LINE_KINDS)[number];

/**
 * Where the project's money comes from (#95), which says how each member gets their cut:
 * - `through_troupe`: paid into Troupe and split there: backing (#97), sales (#38) or tickets.
 * - `kept`: each member's own earnings on their own channel, such as ad revenue. Nothing to split.
 * - `settled_up`: lands with one member, the receiver, who pays it in to be split (#100).
 */
export const SOURCE_KINDS = ['through_troupe', 'kept', 'settled_up'] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

/**
 * What a member who leaves keeps: the share their approved parts earned (`keep_approved`), or
 * nothing (`forfeit`).
 */
export const LEAVER_RULES = ['keep_approved', 'forfeit'] as const;
export type LeaverRule = (typeof LEAVER_RULES)[number];

/** The currency of terms that name none. */
export const DEFAULT_CURRENCY: Currency = 'usd';
export const DEFAULT_LEAVER_RULE: LeaverRule = 'keep_approved';
/**
 * The source terms list when a proposal names none: each member's own channels, kept. Its key is
 * the same in every version, and any version may send it back.
 */
export const DEFAULT_SOURCE_KEY = 'own_channels';
export const DEFAULT_SOURCE_LABEL = "Each member's own channels";

export interface Deliverable {
  /** Stays the same across versions, so a diff tells a changed deliverable from a new one. */
  readonly key: string;
  /** The member who delivers it. */
  readonly userId: string;
  readonly description: string;
  readonly quantity: number;
  /** `YYYY-MM-DD`, in the project's time zone. */
  readonly dueDate: string | null;
}

/**
 * What one member is paid (#95), at the end, from what the project brings in: a share of it, in
 * basis points (10,000 = 100%); a fixed amount, in cents of the terms' currency; or a credit, and
 * no money.
 */
export type MemberPay =
  | { readonly kind: 'share'; readonly bps: number }
  | { readonly kind: 'fixed'; readonly cents: number }
  | { readonly kind: 'credit' };

/** A member's line in the split: who, and what they are paid. */
export type SplitLine = MemberPay & { readonly userId: string };

/** One way the project makes money (#95). */
export interface RevenueSource {
  /** Stays the same across versions, so a diff tells a changed source from a new one. */
  readonly key: string;
  readonly label: string;
  readonly kind: SourceKind;
  /** The member a `settled_up` source lands with, who pays it in; null for other kinds. */
  readonly receiverId: string | null;
}

export interface Terms {
  /** `YYYY-MM-DD`, in the project's time zone. */
  readonly startDate: string | null;
  readonly endDate: string | null;
  /** The day everyone posts their part. */
  readonly releaseDate: string | null;
  readonly notes: string | null;
  readonly deliverables: readonly Deliverable[];
  /** Every member, in the order the proposer gave. Shares add up to 10,000 basis points. */
  readonly split: readonly SplitLine[];
  /** Every amount in the terms is in this currency. */
  readonly currency: Currency;
  /** Every way the project makes money, in the proposer's order. */
  readonly sources: readonly RevenueSource[];
  /**
   * Whether approved costs are repaid before fixed amounts and shares (#40, #44). Off unless the
   * team turns it on: what a member chips in for a cost never changes their cut (#143).
   */
  readonly costsRepaidFirst: boolean;
  /** Whose idea the project is, should it end without shipping. */
  readonly conceptOwnerId: string;
  readonly leaverRule: LeaverRule;
}

export interface Acceptance {
  readonly userId: string;
  readonly acceptedAt: Date;
}

export interface TermsProposal extends Terms {
  readonly id: string;
  readonly projectId: string;
  /** 1, 2, 3, … within the project. */
  readonly version: number;
  /** The version this one answers or builds on, if any. */
  readonly parentVersion: number | null;
  readonly proposedBy: string;
  readonly status: ProposalStatus;
  /** Who has accepted this version: the proposer from the start. */
  readonly acceptances: readonly Acceptance[];
  readonly createdAt: Date;
  /** When it stopped being open. */
  readonly closedAt: Date | null;
}

export interface DeliverableInput {
  /** A deliverable of the version this one builds on; left out for a new deliverable. */
  readonly key?: string;
  readonly userId: string;
  readonly description: string;
  /** Default 1. */
  readonly quantity?: number;
  readonly dueDate?: string | null;
}

/** A split line as a caller sends it: a line without a kind is a share. */
export type SplitLineInput =
  | { readonly userId: string; readonly kind?: 'share'; readonly bps: number }
  | { readonly userId: string; readonly kind: 'fixed'; readonly cents: number }
  | { readonly userId: string; readonly kind: 'credit' };

export interface SourceInput {
  /** A source of the version this one builds on; left out for a new source. */
  readonly key?: string;
  readonly label: string;
  readonly kind: SourceKind;
  readonly receiverId?: string | null;
}

export interface TermsInput {
  readonly startDate?: string | null;
  readonly endDate?: string | null;
  readonly releaseDate?: string | null;
  readonly notes?: string | null;
  readonly deliverables: readonly DeliverableInput[];
  readonly split: readonly SplitLineInput[];
  /** Default `usd`. Any case. */
  readonly currency?: string;
  /** Default: one `kept` source, each member's own channels. */
  readonly sources?: readonly SourceInput[];
  /** Default false. */
  readonly costsRepaidFirst?: boolean;
  /** Default: `TermsRules.defaultConceptOwnerId`. */
  readonly conceptOwnerId?: string;
  /** Default `keep_approved`. */
  readonly leaverRule?: LeaverRule;
}

/** What a proposal is checked against. */
export interface TermsRules {
  /** The project's current members: the split covers exactly them, and they deliver. */
  readonly memberIds: readonly string[];
  /** Keys of the deliverables in the version built on. */
  readonly knownKeys: ReadonlySet<string>;
  /** Keys of the sources in the version built on. The default source's key is always known. */
  readonly knownSourceKeys: ReadonlySet<string>;
  /** Makes the key of a new deliverable or source. */
  readonly newKey: () => string;
  /** Whose idea the project is when the terms name nobody: a member of it. */
  readonly defaultConceptOwnerId: string;
  /** What a launched campaign holds the terms to (#97); none before one launches. */
  readonly lock?: TermsLock | null;
  /** What the offers on sale hold the terms to (#144); none while nothing is on sale. */
  readonly salesLock?: SalesLock | null;
}

/**
 * What a launched campaign (#97) holds every later version of the terms to: backers pledged in
 * its currency, and its pledges count under its source, which stays one paid through Troupe.
 * While it holds backers' money, or may yet, the terms keep a release date (#99), which the
 * 90-day rule counts from.
 */
export interface TermsLock {
  readonly currency: Currency;
  readonly sourceKey: string;
  readonly releaseDate: boolean;
}

/** The ways terms break a lock, as field errors: none when they keep to it. */
export function lockBreaks(
  terms: Pick<Terms, 'currency' | 'sources' | 'releaseDate'>,
  lock: TermsLock,
): FieldError[] {
  const errors: FieldError[] = [];
  if (terms.currency !== lock.currency) {
    errors.push({
      path: 'currency',
      code: 'currency_locked',
      message: `Backers pledged in ${lock.currency.toUpperCase()}, so the terms keep it.`,
    });
  }
  const source = terms.sources.find(({ key }) => key === lock.sourceKey);
  if (source?.kind !== 'through_troupe') {
    errors.push({
      path: 'sources',
      code: 'source_locked',
      message:
        'The campaign counts its pledges under one of the sources paid through Troupe, so the ' +
        'terms keep it, paid through Troupe.',
    });
  }
  if (lock.releaseDate && terms.releaseDate === null) {
    errors.push({
      path: 'releaseDate',
      code: 'release_date_locked',
      message:
        'Backers were promised a release date, and are refunded if the project has not shipped ' +
        '90 days after it, so the terms keep one.',
    });
  }
  return errors;
}

/**
 * What the offers on sale (#38) hold every later version of the terms to (#144): buyers pay in
 * their currency, and each offer's sales count under its source, which stays one paid through
 * Troupe. Taking the offers off the page lifts it.
 */
export interface SalesLock {
  readonly currency: Currency;
  readonly sourceKeys: readonly string[];
}

/** How terms break what the offers on sale hold them to, as field errors: none if they keep it. */
export function salesLockBreaks(
  terms: Pick<Terms, 'currency' | 'sources'>,
  lock: SalesLock,
): FieldError[] {
  const errors: FieldError[] = [];
  if (terms.currency !== lock.currency) {
    errors.push({
      path: 'currency',
      code: 'currency_locked',
      message:
        `Buyers pay for what is on sale in ${lock.currency.toUpperCase()}, so the terms keep it. ` +
        'Take the offers off the page first.',
    });
  }
  const kept = (key: string) =>
    terms.sources.find((source) => source.key === key)?.kind === 'through_troupe';
  if (!lock.sourceKeys.every(kept)) {
    errors.push({
      path: 'sources',
      code: 'source_locked',
      message:
        'An offer on sale counts its sales under one of the sources paid through Troupe, so the ' +
        'terms keep it, paid through Troupe. Take the offer off the page first.',
    });
  }
  return errors;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar date written `YYYY-MM-DD`. */
export function isIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

function dateField(
  value: string | null | undefined,
  path: string,
  errors: FieldError[],
): string | null {
  if (value === undefined || value === null) return null;
  if (isIsoDate(value)) return value;
  errors.push({ path, code: 'date_invalid', message: 'Use a date such as 2026-05-01.' });
  return null;
}

/**
 * Checks proposed terms against the project's members and the version they build on, and
 * normalizes them: text cleaned, new deliverables and sources given keys, defaults filled in.
 * Each version is the whole terms, so a field left out takes its default, not the value of the
 * version it answers.
 *
 * @throws Validation `terms_invalid`, with a field error (and code) per problem
 */
export function parseTerms(input: TermsInput, rules: TermsRules): Terms {
  const errors: FieldError[] = [];
  const members = new Set(rules.memberIds);

  const startDate = dateField(input.startDate, 'startDate', errors);
  const endDate = dateField(input.endDate, 'endDate', errors);
  const releaseDate = dateField(input.releaseDate, 'releaseDate', errors);
  if (startDate !== null && endDate !== null && endDate < startDate) {
    errors.push({
      path: 'endDate',
      code: 'end_before_start',
      message: 'The end date comes before the start date.',
    });
  }
  if (startDate !== null && releaseDate !== null && releaseDate < startDate) {
    errors.push({
      path: 'releaseDate',
      code: 'release_before_start',
      message: 'The release date comes before the start date.',
    });
  }
  const notes = input.notes === undefined || input.notes === null ? '' : cleanText(input.notes);
  if (textLength(notes) > MAX_TERMS_NOTES_LENGTH) {
    errors.push({
      path: 'notes',
      code: 'notes_too_long',
      message: `Notes have at most ${MAX_TERMS_NOTES_LENGTH} characters.`,
    });
  }
  const deliverables = parseDeliverables(input.deliverables, members, rules, errors);
  const split = parseSplit(input.split, members, errors);
  const currency = parseTermsCurrency(input.currency, errors);
  const sources = parseSources(input.sources, members, rules, errors);
  // A currency that isn't supported has its own error already.
  const currencyChecked = !errors.some(({ path }) => path === 'currency');
  const breaks = [
    ...(rules.lock === undefined || rules.lock === null
      ? []
      : lockBreaks({ currency, sources, releaseDate }, rules.lock)),
    ...(rules.salesLock === undefined || rules.salesLock === null
      ? []
      : salesLockBreaks({ currency, sources }, rules.salesLock)),
  ];
  for (const error of breaks) {
    if (error.path === 'currency' && !currencyChecked) continue;
    // A campaign and an offer can hold the same field: one error says it.
    if (errors.some(({ path, code }) => path === error.path && code === error.code)) continue;
    errors.push(error);
  }
  const conceptOwnerId = input.conceptOwnerId ?? rules.defaultConceptOwnerId;
  if (!members.has(conceptOwnerId)) {
    errors.push({
      path: 'conceptOwnerId',
      code: 'not_a_member',
      message: 'The concept owner is a member of the project.',
    });
  }
  if (errors.length > 0) {
    const message = errors.length === 1 ? errors[0]!.message : 'Some of the terms are not valid.';
    throw new Validation('terms_invalid', message, errors);
  }
  return {
    startDate,
    endDate,
    releaseDate,
    notes: notes.length === 0 ? null : notes,
    deliverables,
    split,
    currency,
    sources,
    costsRepaidFirst: input.costsRepaidFirst ?? false,
    conceptOwnerId,
    leaverRule: input.leaverRule ?? DEFAULT_LEAVER_RULE,
  };
}

/**
 * Gives each listed deliverable or source its key: the one it had in the version built on, or a
 * new one. A key that version doesn't have, or one listed twice, is an error.
 */
function keyGiver(
  noun: 'deliverable' | 'source',
  known: (key: string) => boolean,
  newKey: () => string,
  errors: FieldError[],
): (key: string | undefined, at: string) => string {
  const given = new Set<string>();
  return (key, at) => {
    if (key !== undefined) {
      if (!known(key)) {
        errors.push({
          path: `${at}.key`,
          code: `${noun}_unknown`,
          message: `Only ${noun}s of the version you build on have a key; leave it out.`,
        });
      } else if (given.has(key)) {
        errors.push({
          path: `${at}.key`,
          code: `${noun}_repeated`,
          message: `Each ${noun} appears once.`,
        });
      }
    }
    const result = key ?? newKey();
    given.add(result);
    return result;
  };
}

function parseDeliverables(
  input: readonly DeliverableInput[],
  members: ReadonlySet<string>,
  rules: TermsRules,
  errors: FieldError[],
): Deliverable[] {
  if (input.length > MAX_DELIVERABLES) {
    errors.push({
      path: 'deliverables',
      code: 'too_many_deliverables',
      message: `Terms list at most ${MAX_DELIVERABLES} deliverables.`,
    });
  }
  const keyOf = keyGiver('deliverable', (key) => rules.knownKeys.has(key), rules.newKey, errors);
  return input.map((item, index): Deliverable => {
    const at = `deliverables.${index}`;
    const key = keyOf(item.key, at);
    if (!members.has(item.userId)) {
      errors.push({
        path: `${at}.userId`,
        code: 'not_a_member',
        message: 'Deliverables are for members of the project.',
      });
    }
    const description = cleanText(item.description);
    if (description.length === 0) {
      errors.push({
        path: `${at}.description`,
        code: 'description_empty',
        message: 'Say what will be delivered.',
      });
    } else if (textLength(description) > MAX_DELIVERABLE_LENGTH) {
      errors.push({
        path: `${at}.description`,
        code: 'description_too_long',
        message: `A deliverable has at most ${MAX_DELIVERABLE_LENGTH} characters.`,
      });
    }
    const quantity = item.quantity ?? 1;
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) {
      errors.push({
        path: `${at}.quantity`,
        code: 'quantity_invalid',
        message: `A quantity is a whole number from 1 to ${MAX_QUANTITY}.`,
      });
    }
    return {
      key,
      userId: item.userId,
      description,
      quantity,
      dueDate: dateField(item.dueDate, `${at}.dueDate`, errors),
    };
  });
}

/**
 * A line for every member. Shares add up to 10,000 basis points, and at least one member is paid
 * a share, so money left over always has somewhere to go.
 */
function parseSplit(
  input: readonly SplitLineInput[],
  members: ReadonlySet<string>,
  errors: FieldError[],
): SplitLine[] {
  const listed = new Set<string>();
  const split: SplitLine[] = [];
  let shares = 0;
  let shareTotal = 0;
  let sharesValid = true;
  input.forEach((line, index) => {
    const at = `split.${index}`;
    if (!members.has(line.userId)) {
      errors.push({
        path: `${at}.userId`,
        code: 'not_a_member',
        message: 'Only members of the project are paid under its terms.',
      });
    } else if (listed.has(line.userId)) {
      errors.push({
        path: `${at}.userId`,
        code: 'member_repeated',
        message: 'Each member appears once in the split.',
      });
    }
    listed.add(line.userId);
    const pay = parsePay(line, at, errors);
    if (line.kind !== 'fixed' && line.kind !== 'credit') {
      shares += 1;
      if (pay?.kind === 'share') shareTotal += pay.bps;
      else sharesValid = false;
    }
    if (pay !== null) split.push({ userId: line.userId, ...pay });
  });
  if (shares === 0) {
    errors.push({
      path: 'split',
      code: 'share_missing',
      message: 'Pay at least one member a share, so money left over has somewhere to go.',
    });
  } else if (sharesValid && shareTotal !== TOTAL_BPS) {
    errors.push({
      path: 'split',
      code: 'split_total',
      message: `Shares add up to ${shareTotal} basis points; they must add up to ${TOTAL_BPS}.`,
    });
  }
  for (const member of members) {
    if (!listed.has(member)) {
      errors.push({
        path: 'split',
        code: 'member_missing',
        message: 'Give every member a line: a share, a fixed amount or a credit.',
      });
    }
  }
  return split;
}

/** A line without a kind is a share. */
function parsePay(line: SplitLineInput, at: string, errors: FieldError[]): MemberPay | null {
  if (line.kind === 'fixed') {
    const { cents } = line;
    if (Number.isInteger(cents) && cents >= MIN_FIXED_CENTS && cents <= MAX_ABS_CENTS) {
      return { kind: 'fixed', cents };
    }
    errors.push({
      path: `${at}.cents`,
      code: 'amount_invalid',
      message: `A fixed amount is a whole number of cents, at least one unit (${MIN_FIXED_CENTS}).`,
    });
    return null;
  }
  if (line.kind === 'credit') return { kind: 'credit' };
  if (isBasisPoints(line.bps)) return { kind: 'share', bps: line.bps };
  errors.push({
    path: `${at}.bps`,
    code: 'bps_invalid',
    message: `A share is a whole number of basis points from 0 to ${TOTAL_BPS}.`,
  });
  return null;
}

function parseTermsCurrency(value: string | undefined, errors: FieldError[]): Currency {
  if (value === undefined) return DEFAULT_CURRENCY;
  const currency = value.trim().toLowerCase();
  if (isCurrency(currency)) return currency;
  errors.push({
    path: 'currency',
    code: 'unsupported_currency',
    message: `Use one of: ${SUPPORTED_CURRENCIES.join(', ')}.`,
  });
  return DEFAULT_CURRENCY;
}

/** The source terms list when a proposal names none. */
export function defaultSource(): RevenueSource {
  return { key: DEFAULT_SOURCE_KEY, label: DEFAULT_SOURCE_LABEL, kind: 'kept', receiverId: null };
}

/** Where the money comes from: a settled-up source lands with a member of the project. */
function parseSources(
  input: readonly SourceInput[] | undefined,
  members: ReadonlySet<string>,
  rules: TermsRules,
  errors: FieldError[],
): RevenueSource[] {
  if (input === undefined) return [defaultSource()];
  if (input.length > MAX_SOURCES) {
    errors.push({
      path: 'sources',
      code: 'too_many_sources',
      message: `Terms list at most ${MAX_SOURCES} sources.`,
    });
  }
  const keyOf = keyGiver(
    'source',
    (key) => key === DEFAULT_SOURCE_KEY || rules.knownSourceKeys.has(key),
    rules.newKey,
    errors,
  );
  return input.map((item, index): RevenueSource => {
    const at = `sources.${index}`;
    const key = keyOf(item.key, at);
    const label = cleanLine(item.label);
    if (label.length === 0) {
      errors.push({ path: `${at}.label`, code: 'label_empty', message: 'Name the source.' });
    } else if (textLength(label) > MAX_SOURCE_LABEL_LENGTH) {
      errors.push({
        path: `${at}.label`,
        code: 'label_too_long',
        message: `A source's label has at most ${MAX_SOURCE_LABEL_LENGTH} characters.`,
      });
    }
    const receiverId = item.receiverId ?? null;
    if (item.kind === 'settled_up') {
      if (receiverId === null) {
        errors.push({
          path: `${at}.receiverId`,
          code: 'receiver_missing',
          message: 'Name the member a settled-up source lands with.',
        });
      } else if (!members.has(receiverId)) {
        errors.push({
          path: `${at}.receiverId`,
          code: 'not_a_member',
          message: 'The receiver is a member of the project.',
        });
      }
    } else if (receiverId !== null) {
      errors.push({
        path: `${at}.receiverId`,
        code: 'receiver_not_allowed',
        message: 'Only a settled-up source lands with one member.',
      });
    }
    return { key, label, kind: item.kind, receiverId };
  });
}

/** Members in the split who have not accepted yet. */
export function awaitingAcceptance(proposal: TermsProposal): string[] {
  const accepted = new Set(proposal.acceptances.map(({ userId }) => userId));
  return proposal.split.map(({ userId }) => userId).filter((userId) => !accepted.has(userId));
}

/** Whether the proposal's split names exactly these members, so it can still be agreed. */
export function coversMembers(proposal: Terms, memberIds: readonly string[]): boolean {
  const listed = new Set(proposal.split.map(({ userId }) => userId));
  return listed.size === memberIds.length && memberIds.every((id) => listed.has(id));
}

const CLOSED_MESSAGES: Readonly<Record<ClosedStatus, string>> = {
  superseded: 'A newer version replaced this one. Answer the open version instead.',
  accepted: 'Everyone already accepted this version.',
  declined: 'This version was declined.',
  withdrawn: 'This version was withdrawn.',
  cancelled: 'This version was cancelled when the members changed. Propose again.',
};

/**
 * Checks that the proposal can still be answered.
 *
 * @throws InvalidState `proposal_<status>`, for example `proposal_superseded`
 */
export function assertOpen(proposal: TermsProposal): void {
  if (proposal.status === 'open') return;
  throw new InvalidState(`proposal_${proposal.status}`, CLOSED_MESSAGES[proposal.status], {
    details: { status: proposal.status, version: proposal.version },
  });
}

export interface Change<T> {
  readonly from: T;
  readonly to: T;
}

export const DELIVERABLE_FIELDS = ['userId', 'description', 'quantity', 'dueDate'] as const;
export type DeliverableField = (typeof DELIVERABLE_FIELDS)[number];
export const SOURCE_FIELDS = ['label', 'kind', 'receiverId'] as const;
export type SourceField = (typeof SOURCE_FIELDS)[number];

/** How an item kept by its key, a deliverable or a source, differs between two versions. */
export interface KeyedDiff<T, F> {
  readonly key: string;
  readonly change: 'added' | 'removed' | 'changed';
  readonly from: T | null;
  readonly to: T | null;
  /** The fields that differ, for a changed item. */
  readonly fields: readonly F[];
}
export type DeliverableDiff = KeyedDiff<Deliverable, DeliverableField>;
export type SourceDiff = KeyedDiff<RevenueSource, SourceField>;

/** A member whose pay differs: null on the side they are missing from. */
export interface SplitDiff {
  readonly userId: string;
  readonly from: MemberPay | null;
  readonly to: MemberPay | null;
}

/** What changed from one version of the terms to another. Unchanged parts are left out. */
export interface TermsDiff {
  readonly startDate: Change<string | null> | null;
  readonly endDate: Change<string | null> | null;
  readonly releaseDate: Change<string | null> | null;
  readonly notes: Change<string | null> | null;
  /** In the order of `to`, then what was removed in the order of `from`. */
  readonly deliverables: readonly DeliverableDiff[];
  /** In the order of `to`, then members only `from` had. */
  readonly split: readonly SplitDiff[];
  readonly currency: Change<Currency> | null;
  /** In the order of `to`, then what was removed in the order of `from`. */
  readonly sources: readonly SourceDiff[];
  readonly costsRepaidFirst: Change<boolean> | null;
  readonly conceptOwnerId: Change<string> | null;
  readonly leaverRule: Change<LeaverRule> | null;
}

function change<T>(from: T, to: T): Change<T> | null {
  return from === to ? null : { from, to };
}

/** What a split line pays, without whom. */
export function payOf(line: SplitLine): MemberPay {
  switch (line.kind) {
    case 'share':
      return { kind: 'share', bps: line.bps };
    case 'fixed':
      return { kind: 'fixed', cents: line.cents };
    case 'credit':
      return { kind: 'credit' };
  }
}

export function samePay(a: MemberPay, b: MemberPay): boolean {
  switch (a.kind) {
    case 'share':
      return b.kind === 'share' && a.bps === b.bps;
    case 'fixed':
      return b.kind === 'fixed' && a.cents === b.cents;
    case 'credit':
      return b.kind === 'credit';
  }
}

function diffKeyed<T extends { readonly key: string }, F extends keyof T>(
  from: readonly T[],
  to: readonly T[],
  fields: readonly F[],
): KeyedDiff<T, F>[] {
  const before = new Map(from.map((item) => [item.key, item]));
  const after = new Set(to.map(({ key }) => key));
  const diffs: KeyedDiff<T, F>[] = [];
  for (const item of to) {
    const old = before.get(item.key);
    if (old === undefined) {
      diffs.push({ key: item.key, change: 'added', from: null, to: item, fields: [] });
      continue;
    }
    const changed = fields.filter((field) => old[field] !== item[field]);
    if (changed.length > 0) {
      diffs.push({ key: item.key, change: 'changed', from: old, to: item, fields: changed });
    }
  }
  for (const item of from) {
    if (!after.has(item.key)) {
      diffs.push({ key: item.key, change: 'removed', from: item, to: null, fields: [] });
    }
  }
  return diffs;
}

function diffSplit(from: readonly SplitLine[], to: readonly SplitLine[]): SplitDiff[] {
  const before = new Map(from.map((line) => [line.userId, payOf(line)]));
  const split: SplitDiff[] = [];
  for (const line of to) {
    const old = before.get(line.userId) ?? null;
    const pay = payOf(line);
    if (old === null || !samePay(old, pay)) split.push({ userId: line.userId, from: old, to: pay });
    before.delete(line.userId);
  }
  for (const [userId, pay] of before) split.push({ userId, from: pay, to: null });
  return split;
}

export function diffTerms(from: Terms, to: Terms): TermsDiff {
  return {
    startDate: change(from.startDate, to.startDate),
    endDate: change(from.endDate, to.endDate),
    releaseDate: change(from.releaseDate, to.releaseDate),
    notes: change(from.notes, to.notes),
    deliverables: diffKeyed(from.deliverables, to.deliverables, DELIVERABLE_FIELDS),
    split: diffSplit(from.split, to.split),
    currency: change(from.currency, to.currency),
    sources: diffKeyed(from.sources, to.sources, SOURCE_FIELDS),
    costsRepaidFirst: change(from.costsRepaidFirst, to.costsRepaidFirst),
    conceptOwnerId: change(from.conceptOwnerId, to.conceptOwnerId),
    leaverRule: change(from.leaverRule, to.leaverRule),
  };
}

/** A member as the starting terms see them: who, and the open role they were picked for. */
export interface StartingMember {
  readonly userId: string;
  readonly roleId: string | null;
}

type FixedOffer = Extract<RolePay, { kind: 'fixed' }>;

/**
 * The terms a new proposal starts from (#95): each member paid what their role offers (#91), and
 * the defaults for the rest. The currency is that of the first fixed amount offered. Members
 * whose role offers nothing the terms can hold (no role, or a fixed amount in another currency)
 * share what is left of the 10,000 basis points evenly, the earliest first for any basis point
 * over. It is only a start: its shares need not add up, and the team changes anything.
 *
 * @param members in the order they joined
 * @param offers each role's pay, by role id
 */
export function startingTerms(
  members: readonly StartingMember[],
  offers: ReadonlyMap<string, RolePay>,
  conceptOwnerId: string,
): Terms {
  const offered = members.map(({ roleId }) => (roleId === null ? undefined : offers.get(roleId)));
  const currency =
    offered.find((pay): pay is FixedOffer => pay?.kind === 'fixed')?.currency ?? DEFAULT_CURRENCY;
  const pays = offered.map((pay): MemberPay | null => {
    switch (pay?.kind) {
      case 'share':
        return { kind: 'share', bps: pay.bps };
      case 'fixed':
        return pay.currency === currency ? { kind: 'fixed', cents: pay.cents } : null;
      case 'credit':
        return { kind: 'credit' };
      case undefined:
        return null;
    }
  });
  const offeredBps = pays.reduce((sum, pay) => sum + (pay?.kind === 'share' ? pay.bps : 0), 0);
  const open = pays.filter((pay) => pay === null).length;
  const left = Math.max(TOTAL_BPS - offeredBps, 0);
  let rank = 0;
  const split = members.map(({ userId }, index): SplitLine => {
    const pay = pays[index] ?? null;
    if (pay !== null) return { userId, ...pay };
    const bps = Math.floor(left / open) + (rank < left % open ? 1 : 0);
    rank += 1;
    return { userId, kind: 'share', bps };
  });
  return {
    startDate: null,
    endDate: null,
    releaseDate: null,
    notes: null,
    deliverables: [],
    split,
    currency,
    sources: [defaultSource()],
    costsRepaidFirst: false,
    conceptOwnerId,
    leaverRule: DEFAULT_LEAVER_RULE,
  };
}
