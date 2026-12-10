import { type Asset, mediaGroupOf } from './assets.js';
import { type FieldError, Forbidden, InvalidState, NotFound, Validation } from './errors.js';
import { isUuid } from './ids.js';
import type { Currency } from './money.js';
import type { RevenueSource, Terms } from './terms.js';
import { cleanText, textLength } from './text.js';
import { localTime } from './timezones.js';
import { checkWebUrl } from './urls.js';

/**
 * Settling up (#100). Some of what a project earns lands with one member: AdSense on a shared
 * upload (YouTube pays only its uploader), a brand deal for the project, any other income outside
 * Troupe. The terms name who receives each such source (`settled_up`, #95). Each month, that
 * member declares what came in, with links and files that show it, and pays it in through
 * Stripe's Checkout. The payment carries Troupe's tag, so the ledger records it as income of its
 * source (#39) and the next payout splits it (#40). Troupe can't see anyone's AdSense: it keeps the
 * record, shows it to everyone in the project, and reminds each receiver every month.
 *
 * A declaration is `declared` until its receiver pays it in (`paid`), or cancels it to declare
 * again (`cancelled`). One of nothing ("nothing came in") is paid at once. A paid one never
 * changes: a correction is a new declaration for the same month.
 */
export const SETTLE_UP_STATUSES = ['declared', 'paid', 'cancelled'] as const;
export type SettleUpStatus = (typeof SETTLE_UP_STATUSES)[number];

export const MAX_SETTLE_UP_LINKS = 5;
export const MAX_SETTLE_UP_FILES = 5;
export const MAX_SETTLE_UP_LINK_LENGTH = 2_048;
export const MAX_SETTLE_UP_NOTE_LENGTH = 2_000;
/**
 * Something declared is from 1 to 100,000 units of the currency, in whole cents: Stripe takes no
 * payment under a unit's worth. Nothing at all is 0.
 */
export const MIN_SETTLE_UP_CENTS = 100;
export const MAX_SETTLE_UP_CENTS = 10_000_000;
/** A source has at most this many declarations a month, cancelled ones included. */
export const MAX_SETTLE_UPS_PER_MONTH = 20;
/**
 * How long a pay-in Checkout stays open: well over the 30 minutes Stripe asks for at least, so
 * that neither clocks nor the call's own time take it under.
 */
export const SETTLE_UP_CHECKOUT_MS = 60 * 60_000;
/** A Checkout this close to its end isn't handed out again: a new one replaces it. */
export const CHECKOUT_REUSE_MARGIN_MS = 10 * 60_000;
/** From this hour on the first of a month, in the project's time zone, receivers are reminded. */
export const SETTLE_UP_REMINDER_HOUR = 9;
/** Without an end date, the months receivers are reminded of: the release month and 11 more. */
export const SETTLE_UP_REMINDER_MONTHS = 12;

export interface SettleUp {
  readonly id: string;
  readonly projectId: string;
  /** The `settled_up` source of the terms it pays in for (#95). */
  readonly sourceKey: string;
  /** The month the money came in, `YYYY-MM`, in the project's time zone. */
  readonly month: string;
  /** What came in, in cents of `currency`; 0 for nothing. */
  readonly amountCents: number;
  /** The agreement's currency when it was declared: what it is paid in. */
  readonly currency: Currency;
  /** https links that show it, such as a report or a contract. */
  readonly links: readonly string[];
  /** The project's files (#24) that show it, such as a screenshot of the report. */
  readonly assetIds: readonly string[];
  readonly note: string | null;
  readonly status: SettleUpStatus;
  /** The source's receiver, who declared it and pays it in. */
  readonly declaredBy: string;
  readonly declaredAt: Date;
  /** How many Checkouts were opened to pay it in, each under its own idempotency key. */
  readonly payAttempts: number;
  /** The last Checkout opened, and when it stops taking payment; null before. Never its URL. */
  readonly checkoutSessionId: string | null;
  readonly checkoutExpiresAt: Date | null;
  /** The payment that paid it in (`pi_…`); null until then, and for nothing declared. */
  readonly paymentIntentId: string | null;
  readonly paidAt: Date | null;
  readonly cancelledAt: Date | null;
  readonly updatedAt: Date;
}

/** What a receiver declares. */
export interface SettleUpInput {
  readonly sourceKey: string;
  readonly month: string;
  readonly amountCents: number;
  readonly links?: readonly string[] | null;
  readonly assetIds?: readonly string[] | null;
  readonly note?: string | null;
}

/** A declaration, checked, in the currency of the terms in force. */
export type Declaration = Pick<
  SettleUp,
  'sourceKey' | 'month' | 'amountCents' | 'currency' | 'links' | 'assetIds' | 'note'
>;

export function settleUpNotFound(): NotFound {
  return new NotFound('settle_up_not_found', 'Settle-up not found.');
}

function settleUpInvalid(errors: readonly FieldError[]): Validation {
  return new Validation('settle_up_invalid', 'Check what you declared.', errors);
}

/**
 * The settled-up source of the terms in force that `userId` declares for, by its key.
 *
 * @returns the source; null when the terms settle up no source by that key, or there are none
 * @throws Forbidden `not_receiver` when it lands with someone else
 */
export function sourceToDeclare(
  terms: Pick<Terms, 'sources'> | null,
  sourceKey: string,
  userId: string,
): RevenueSource | null {
  const source =
    terms?.sources.find(({ key, kind }) => key === sourceKey && kind === 'settled_up') ?? null;
  if (source !== null && source.receiverId !== userId) {
    throw new Forbidden(
      'not_receiver',
      'Only the member this source lands with declares it: the terms name its receiver.',
      { details: { sourceKey } },
    );
  }
  return source;
}

/** What a declaration is checked against. */
export interface DeclarationRules {
  /** The agreement in force; null before the first. */
  readonly terms: Pick<Terms, 'sources' | 'currency'> | null;
  /** Who declares. */
  readonly userId: string;
  /** The project's first month, in its time zone. */
  readonly firstMonth: string;
  /** This month, in its time zone. */
  readonly thisMonth: string;
}

/**
 * Checks a declaration, every rule at once: a settled-up source of the terms in force that lands
 * with its declarer, a month from the project's first to this one, 0 or from 1 to 100,000 units
 * of the currency, up to 5 https links and 5 of the project's files, and a note of at most 2,000
 * characters. It is in the terms' currency.
 *
 * @throws Forbidden `not_receiver` for a source that lands with someone else
 * @throws Validation `settle_up_invalid`
 */
export function parseDeclaration(input: SettleUpInput, rules: DeclarationRules): Declaration {
  const source = sourceToDeclare(rules.terms, input.sourceKey, rules.userId);
  const errors: FieldError[] = [];
  if (source === null) {
    errors.push({
      path: 'sourceKey',
      code: 'not_settled_up',
      message: 'The terms in force settle up no source by this key.',
    });
  }
  if (!isMonth(input.month)) {
    errors.push({
      path: 'month',
      code: 'month_invalid',
      message: 'Write the month as YYYY-MM, such as 2027-03.',
    });
  } else if (input.month < rules.firstMonth) {
    errors.push({
      path: 'month',
      code: 'month_too_early',
      message: 'The project started after this month.',
    });
  } else if (input.month > rules.thisMonth) {
    errors.push({
      path: 'month',
      code: 'month_in_future',
      message: 'Declare a month once it has begun.',
    });
  }
  const { amountCents } = input;
  const amountOk =
    Number.isInteger(amountCents) &&
    (amountCents === 0 ||
      (amountCents >= MIN_SETTLE_UP_CENTS && amountCents <= MAX_SETTLE_UP_CENTS));
  if (!amountOk) {
    errors.push({
      path: 'amountCents',
      code: 'amount_invalid',
      message:
        'Declare 0 when nothing came in, or from 1 to 100,000 units of the currency, in whole ' +
        'cents.',
    });
  }
  const links = parseLinks(input.links ?? [], errors);
  const assetIds = parseFileIds(input.assetIds ?? [], errors);
  const note = cleanText(input.note ?? '');
  if (textLength(note) > MAX_SETTLE_UP_NOTE_LENGTH) {
    errors.push({
      path: 'note',
      code: 'note_too_long',
      message: `A note has at most ${MAX_SETTLE_UP_NOTE_LENGTH.toLocaleString('en-US')} characters.`,
    });
  }
  // Without terms, the source is wrong already.
  if (errors.length > 0 || rules.terms === null) throw settleUpInvalid(errors);
  return {
    sourceKey: input.sourceKey,
    month: input.month,
    amountCents,
    currency: rules.terms.currency,
    links,
    assetIds,
    note: note === '' ? null : note,
  };
}

function parseLinks(given: readonly string[], errors: FieldError[]): string[] {
  const links: string[] = [];
  const written = given.map((link) => link.trim()).filter((link) => link !== '');
  if (written.length > MAX_SETTLE_UP_LINKS) {
    errors.push({
      path: 'links',
      code: 'too_many_links',
      message: `Show it with up to ${MAX_SETTLE_UP_LINKS} links.`,
    });
    return links;
  }
  written.forEach((link, index) => {
    const checked = checkWebUrl(link, MAX_SETTLE_UP_LINK_LENGTH);
    if (!('url' in checked)) {
      errors.push({ path: `links.${index}`, code: checked.code, message: checked.message });
    } else if (links.includes(checked.url)) {
      errors.push({
        path: `links.${index}`,
        code: 'link_repeated',
        message: 'This link is there already.',
      });
    } else {
      links.push(checked.url);
    }
  });
  return links;
}

const fileNotFound = {
  code: 'file_not_found',
  message: "This isn't one of the project's files. Upload it first.",
} as const;

function parseFileIds(given: readonly string[], errors: FieldError[]): string[] {
  if (given.length > MAX_SETTLE_UP_FILES) {
    errors.push({
      path: 'assetIds',
      code: 'too_many_files',
      message: `Show it with up to ${MAX_SETTLE_UP_FILES} files.`,
    });
    return [];
  }
  given.forEach((id, index) => {
    if (!isUuid(id)) {
      errors.push({ path: `assetIds.${index}`, ...fileNotFound });
    } else if (given.indexOf(id) !== index) {
      errors.push({
        path: `assetIds.${index}`,
        code: 'file_repeated',
        message: 'This file is there already.',
      });
    }
  });
  return [...given];
}

/**
 * Checks a declaration's files against what the project holds: each is one of its files,
 * complete, and not a video, which goes as a link.
 *
 * @param ready the project's ready files and links among the declaration's
 * @param pendingOwn which of the rest are the declarer's own uploads not completed yet
 * @throws Validation `settle_up_invalid`, naming each file with its code: `file_not_found`,
 *   `file_incomplete`, `not_a_file` for a link, and `video_file`
 */
export function assertEvidenceFiles(
  assetIds: readonly string[],
  ready: readonly Pick<Asset, 'id' | 'kind' | 'file'>[],
  pendingOwn: ReadonlySet<string>,
): void {
  const byId = new Map(ready.map((asset) => [asset.id, asset]));
  const errors: FieldError[] = [];
  assetIds.forEach((id, index) => {
    const path = `assetIds.${index}`;
    const asset = byId.get(id);
    if (asset === undefined) {
      errors.push(
        pendingOwn.has(id)
          ? { path, code: 'file_incomplete', message: 'Finish uploading this file first.' }
          : { path, ...fileNotFound },
      );
    } else if (asset.kind !== 'file' || asset.file === null) {
      errors.push({
        path,
        code: 'not_a_file',
        message: "This is a link: give its address with the settle-up's links.",
      });
    } else if (mediaGroupOf(asset.file.mediaType) === 'video') {
      errors.push({
        path,
        code: 'video_file',
        message: 'Troupe keeps no videos: give a link to it instead.',
      });
    }
  });
  if (errors.length > 0) throw settleUpInvalid(errors);
}

/**
 * A new declaration, by the source's receiver. One of nothing is paid at once: there is nothing
 * to pay in.
 */
export function declaredSettleUp(
  base: Pick<SettleUp, 'id' | 'projectId' | 'declaredBy'>,
  declaration: Declaration,
  at: Date,
): SettleUp {
  const nothing = declaration.amountCents === 0;
  return {
    ...base,
    ...declaration,
    status: nothing ? 'paid' : 'declared',
    declaredAt: at,
    payAttempts: 0,
    checkoutSessionId: null,
    checkoutExpiresAt: null,
    paymentIntentId: null,
    paidAt: nothing ? at : null,
    cancelledAt: null,
    updatedAt: at,
  };
}

/**
 * Checks there is room for another declaration of a source's month, and that none of them waits
 * to be paid in.
 *
 * @param month the source's declarations for that month, cancelled ones included
 * @throws InvalidState `settle_up_open`, or `too_many_settle_ups` once the month has 20
 */
export function assertDeclarable(month: readonly Pick<SettleUp, 'status'>[]): void {
  if (month.some(({ status }) => status === 'declared')) {
    throw new InvalidState(
      'settle_up_open',
      'This month already has a declaration waiting to be paid in: pay it in, or cancel it and ' +
        'declare again.',
    );
  }
  if (month.length >= MAX_SETTLE_UPS_PER_MONTH) {
    throw new InvalidState(
      'too_many_settle_ups',
      `A source has at most ${MAX_SETTLE_UPS_PER_MONTH} declarations a month.`,
    );
  }
}

/**
 * Checks it still waits to be paid in: a paid one never changes, and a cancelled one is gone.
 *
 * @throws InvalidState `settle_up_paid` or `settle_up_cancelled`
 */
export function assertDeclared(settleUp: Pick<SettleUp, 'status'>): void {
  if (settleUp.status === 'paid') throw settleUpPaid();
  if (settleUp.status === 'cancelled') {
    throw new InvalidState('settle_up_cancelled', 'This settle-up was cancelled.');
  }
}

export function settleUpPaid(): InvalidState {
  return new InvalidState(
    'settle_up_paid',
    'This settle-up is paid in already: a correction is a new declaration.',
  );
}

/** Whether its last Checkout can still be handed out: open for a while yet. */
export function checkoutReusable(
  settleUp: Pick<SettleUp, 'checkoutSessionId' | 'checkoutExpiresAt'>,
  now: Date,
): boolean {
  return (
    settleUp.checkoutSessionId !== null &&
    settleUp.checkoutExpiresAt !== null &&
    settleUp.checkoutExpiresAt.getTime() - now.getTime() > CHECKOUT_REUSE_MARGIN_MS
  );
}

/** Takes the next pay-in attempt, before its Checkout is opened. */
export function reservedSettleUp(settleUp: SettleUp, at: Date): SettleUp {
  return { ...settleUp, payAttempts: settleUp.payAttempts + 1, updatedAt: at };
}

/** Keeps the Checkout opened for its attempt. */
export function openedSettleUp(
  settleUp: SettleUp,
  checkout: { readonly id: string; readonly expiresAt: Date },
  at: Date,
): SettleUp {
  return {
    ...settleUp,
    checkoutSessionId: checkout.id,
    checkoutExpiresAt: checkout.expiresAt,
    updatedAt: at,
  };
}

/** Paid in, by the payment Stripe made. */
export function paidSettleUp(settleUp: SettleUp, paymentIntentId: string, at: Date): SettleUp {
  return { ...settleUp, status: 'paid', paymentIntentId, paidAt: at, updatedAt: at };
}

export function cancelledSettleUp(settleUp: SettleUp, at: Date): SettleUp {
  return { ...settleUp, status: 'cancelled', cancelledAt: at, updatedAt: at };
}

// --- Months -------------------------------------------------------------------------------------

/** Whether `value` is a month, `YYYY-MM`. */
export function isMonth(value: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

/** The month `count` months after `month`; a negative count goes back. */
export function addMonths(month: string, count: number): string {
  const [year = 0, number = 1] = month.split('-').map(Number);
  const index = year * 12 + (number - 1) + count;
  const shifted = (index % 12) + 1;
  return `${String(Math.floor(index / 12)).padStart(4, '0')}-${String(shifted).padStart(2, '0')}`;
}

/** A month in words, for people: `March 2027` for `2027-03`. */
export function monthInWords(month: string): string {
  return new Date(`${month}-01T00:00:00.000Z`).toLocaleString('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** The month a time falls in, in a time zone: in UTC for one that isn't known. */
export function monthAt(at: Date, timezone: string): string {
  try {
    return localTime(at, timezone).day.slice(0, 7);
  } catch {
    return at.toISOString().slice(0, 7);
  }
}

/**
 * The month whose declarations receivers are reminded of now, in the project's time zone: last
 * month, from 9:00 on the first. Null before then, and in a time zone that isn't known.
 */
export function monthToRemind(now: Date, timezone: string): string | null {
  try {
    const local = localTime(now, timezone);
    if (local.day.endsWith('-01') && local.hour < SETTLE_UP_REMINDER_HOUR) return null;
    return addMonths(local.day.slice(0, 7), -1);
  } catch {
    return null;
  }
}

/**
 * Whether the terms remind receivers of a month: from the release date's month to the end
 * date's, or to the twelfth month counting the release month without an end date. Never without
 * a release date.
 */
export function remindsOf(terms: Pick<Terms, 'releaseDate' | 'endDate'>, month: string): boolean {
  if (terms.releaseDate === null) return false;
  const first = terms.releaseDate.slice(0, 7);
  const last =
    terms.endDate === null
      ? addMonths(first, SETTLE_UP_REMINDER_MONTHS - 1)
      : terms.endDate.slice(0, 7);
  return month >= first && month <= last;
}
