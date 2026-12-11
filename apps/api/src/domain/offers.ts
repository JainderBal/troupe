import { type FieldError, InvalidState, NotFound, Validation } from './errors.js';
import { isUuid } from './ids.js';
import type { Currency } from './money.js';
import { type ProjectStatus, projectEndedError } from './projects.js';
import {
  DEFAULT_SOURCE_KEY,
  type RevenueSource,
  type SalesLock,
  salesLockBreaks,
  type Terms,
} from './terms.js';
import { cleanLine, cleanText, textLength } from './text.js';
import { checkWebUrl } from './urls.js';

/**
 * Selling from the project's page (#38, #144). While the page is open, its owners put things on
 * sale: tickets to the event, pre-orders, merch, or the finished thing once it is out. An offer
 * is a `draft` until an owner puts it on sale (`active`), and `archived` once taken off the page,
 * until it goes on sale again. Buyers pay its price on Stripe's Checkout, and each sale is income
 * of the source of the terms the offer names (#95), credited to the member whose link brought
 * the buyer (#52), and split at the next payout (#40).
 *
 * Offers go on sale once the team has agreed a source paid through Troupe, before the project is
 * done or after. While one is on sale, the terms keep its currency and its source (`salesLock`),
 * so nothing changes under a buyer. Buyers' money, like backers' (#97), is never spent before a
 * payout, so a project cancelled before it ships (#99) gives every sale back, less Stripe's fee.
 */
export const OFFER_STATUSES = ['draft', 'active', 'archived'] as const;
export type OfferStatus = (typeof OFFER_STATUSES)[number];

export const MAX_OFFER_TITLE_LENGTH = 120;
export const MAX_OFFER_DESCRIPTION_LENGTH = 2_000;
/** A price is from 1 to 10,000 units of the currency, in whole cents, as a pledge is. */
export const MIN_PRICE_CENTS = 100;
export const MAX_PRICE_CENTS = 1_000_000;
/** A project has at most this many offers, archived ones included. */
export const MAX_OFFERS = 50;
/** An offer with a limit sells from 1 to this many in all (#147), as a reward takes backers. */
export const MAX_OFFER_LIMIT = 100_000;
/**
 * How long a buyer's Checkout stays open: well over the 30 minutes Stripe asks for at least, so
 * that neither clocks nor the call's own time take it under.
 */
export const SALE_CHECKOUT_MS = 60 * 60_000;

export interface Offer {
  readonly id: string;
  readonly projectId: string;
  readonly status: OfferStatus;
  readonly title: string;
  readonly description: string | null;
  /** What a buyer pays, in cents of its currency. */
  readonly priceCents: number;
  /** Where buyers land once they have paid, such as the course's page; null for the project page. */
  readonly thankYouUrl: string | null;
  /**
   * How many can sell in all (#147), such as the seats at a dinner or the copies printed; null
   * for no limit.
   */
  readonly limit: number | null;
  /**
   * The revenue source (#95) its sales count under, one paid through Troupe. Owners name it, or
   * leave it null for the agreement's only one, which going on sale fills in.
   */
  readonly sourceKey: string | null;
  /** The agreement's currency, fixed when it first goes on sale; null before. */
  readonly currency: Currency | null;
  /** When it last went on sale; null for a draft that never has. */
  readonly activatedAt: Date | null;
  /** When it was taken off the page; null unless it is archived. */
  readonly archivedAt: Date | null;
  /** Stripe's product for it (`stripeProductId`), once made; null before. */
  readonly stripeProductId: string | null;
  /** Stripe's price for it, and what that price charges, once made; null before. */
  readonly stripePriceId: string | null;
  readonly stripePriceCents: number | null;
  /** The version Stripe's product and price were last brought in line with; null before. */
  readonly syncedVersion: number | null;
  readonly version: number;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** An offer's fields as owners write them; a change leaves out what stays. */
export interface OfferInput {
  readonly title: string;
  readonly description?: string | null;
  readonly priceCents: number;
  readonly thankYouUrl?: string | null;
  readonly sourceKey?: string | null;
  readonly limit?: number | null;
}

export type OfferPatch = Partial<OfferInput>;

/** An offer's fields, checked. */
export type OfferFields = Pick<
  Offer,
  'title' | 'description' | 'priceCents' | 'thankYouUrl' | 'sourceKey' | 'limit'
>;

export function offerNotFound(): NotFound {
  return new NotFound('offer_not_found', 'Offer not found.');
}

/** Whole cents from `min` to `max`. */
function centsBetween(value: number, min: number, max: number): boolean {
  return Number.isInteger(value) && value >= min && value <= max;
}

/** Cents as whole units, for messages: `10,000`. */
function units(cents: number): string {
  return (cents / 100).toLocaleString('en-US');
}

/**
 * Checks an offer's fields, every rule at once: a title of 1 to 120 characters on one line, a
 * description of at most 2,000 (an empty one is none), a price from 1 to 10,000 units of the
 * currency, an https link to land on, a source's key, and a limit from 1 to 100,000.
 *
 * @throws Validation `offer_invalid`
 */
export function parseOffer(input: OfferInput): OfferFields {
  const errors: FieldError[] = [];
  const title = cleanLine(input.title);
  if (title.length === 0) {
    errors.push({ path: 'title', code: 'title_empty', message: 'An offer needs a title.' });
  } else if (textLength(title) > MAX_OFFER_TITLE_LENGTH) {
    errors.push({
      path: 'title',
      code: 'title_too_long',
      message: `An offer's title has at most ${MAX_OFFER_TITLE_LENGTH} characters.`,
    });
  }
  const description = cleanText(input.description ?? '');
  if (textLength(description) > MAX_OFFER_DESCRIPTION_LENGTH) {
    errors.push({
      path: 'description',
      code: 'description_too_long',
      message: `An offer's description has at most ${MAX_OFFER_DESCRIPTION_LENGTH.toLocaleString('en-US')} characters.`,
    });
  }
  if (!centsBetween(input.priceCents, MIN_PRICE_CENTS, MAX_PRICE_CENTS)) {
    errors.push({
      path: 'priceCents',
      code: 'price_invalid',
      message: `A price is from ${units(MIN_PRICE_CENTS)} to ${units(MAX_PRICE_CENTS)} units of the currency, in whole cents.`,
    });
  }
  let thankYouUrl: string | null = null;
  const link = input.thankYouUrl?.trim() ?? '';
  if (link !== '') {
    const checked = checkWebUrl(link);
    if ('url' in checked) thankYouUrl = checked.url;
    else errors.push({ path: 'thankYouUrl', code: checked.code, message: checked.message });
  }
  const sourceKey = input.sourceKey ?? null;
  if (sourceKey !== null && sourceKey !== DEFAULT_SOURCE_KEY && !isUuid(sourceKey)) {
    errors.push({
      path: 'sourceKey',
      code: 'source_unknown',
      message: 'Name a revenue source of the terms by its key.',
    });
  }
  const limit = input.limit ?? null;
  if (limit !== null && !(Number.isInteger(limit) && limit >= 1 && limit <= MAX_OFFER_LIMIT)) {
    errors.push({
      path: 'limit',
      code: 'limit_invalid',
      message: `An offer's limit is from 1 to ${MAX_OFFER_LIMIT.toLocaleString('en-US')}.`,
    });
  }
  if (errors.length > 0) {
    const message = errors.length === 1 ? errors[0]!.message : 'Some offer fields are not valid.';
    throw new Validation('offer_invalid', message, errors);
  }
  return {
    title,
    description: description === '' ? null : description,
    priceCents: input.priceCents,
    thankYouUrl,
    sourceKey,
    limit,
  };
}

/** What makes or changes an offer beside its fields. */
export interface OfferContext {
  readonly projectStatus: ProjectStatus;
  readonly at: Date;
}

/** Offers are written in a project that isn't cancelled. */
function assertNotCancelled(status: ProjectStatus): void {
  if (status === 'cancelled') throw projectEndedError('cancelled');
}

/**
 * Checks that the project can take one more offer.
 *
 * @throws InvalidState `too_many_offers` once it has `MAX_OFFERS`, archived ones included
 */
export function assertRoomForOffer(count: number): void {
  if (count >= MAX_OFFERS) {
    throw new InvalidState(
      'too_many_offers',
      `A project has at most ${MAX_OFFERS} offers, archived ones included. Change one instead.`,
    );
  }
}

/**
 * A new offer, a draft. Owners write offers before the project is done, to have them ready.
 *
 * @throws InvalidState `project_cancelled`
 * @throws Validation `offer_invalid`
 */
export function newOffer(
  ids: { readonly id: string; readonly projectId: string; readonly createdBy: string },
  input: OfferInput,
  context: OfferContext,
): Offer {
  assertNotCancelled(context.projectStatus);
  return {
    ...ids,
    status: 'draft',
    ...parseOffer(input),
    currency: null,
    activatedAt: null,
    archivedAt: null,
    stripeProductId: null,
    stripePriceId: null,
    stripePriceCents: null,
    syncedVersion: null,
    version: 1,
    createdAt: context.at,
    updatedAt: context.at,
  };
}

/**
 * The offer with `patch` applied; the same offer when it changes nothing. Its price, words and
 * limit change while it is on sale too: new Checkouts take them, and a limit below what sold
 * leaves nothing to buy. Its source changes only while it is off sale, as going on sale checks it
 * against the agreement.
 *
 * @throws InvalidState `project_cancelled`, or `offer_on_sale` for a new source while on sale
 * @throws Validation `offer_invalid`
 */
export function changeOffer(offer: Offer, patch: OfferPatch, context: OfferContext): Offer {
  assertNotCancelled(context.projectStatus);
  const fields = parseOffer({
    title: patch.title ?? offer.title,
    description: patch.description === undefined ? offer.description : patch.description,
    priceCents: patch.priceCents ?? offer.priceCents,
    thankYouUrl: patch.thankYouUrl === undefined ? offer.thankYouUrl : patch.thankYouUrl,
    sourceKey: patch.sourceKey === undefined ? offer.sourceKey : patch.sourceKey,
    limit: patch.limit === undefined ? offer.limit : patch.limit,
  });
  if (
    fields.title === offer.title &&
    fields.description === offer.description &&
    fields.priceCents === offer.priceCents &&
    fields.thankYouUrl === offer.thankYouUrl &&
    fields.sourceKey === offer.sourceKey &&
    fields.limit === offer.limit
  ) {
    return offer;
  }
  if (offer.status === 'active' && fields.sourceKey !== offer.sourceKey) {
    throw new InvalidState(
      'offer_on_sale',
      'The offer is on sale, so its sales keep counting under its source. Archive it first.',
    );
  }
  return { ...offer, ...fields, version: offer.version + 1, updatedAt: context.at };
}

/** What putting an offer on sale reads beside it. */
export interface ActivationContext extends OfferContext {
  /** The agreement in force; null before the team agreed terms. */
  readonly agreement: Pick<Terms, 'currency' | 'sources'> | null;
  /** The terms proposal still open, if any, which mustn't undo what going on sale holds. */
  readonly openTerms: Pick<Terms, 'currency' | 'sources'> | null;
}

/**
 * The offer, on sale: from a draft, or again once archived, before the project is done or after.
 * It takes an agreement that lists a source paid through Troupe: the one the offer names, or the
 * agreement's only one when it names none. Its currency is the agreement's, fixed the first time.
 *
 * @throws InvalidState `offer_on_sale`, `project_cancelled`, `sales_not_agreed`,
 *   `sales_source_unclear`, `currency_changed` or `open_terms_conflict`
 */
export function activateOffer(offer: Offer, context: ActivationContext): Offer {
  if (offer.status === 'active') {
    throw new InvalidState('offer_on_sale', 'The offer is on sale already.');
  }
  assertNotCancelled(context.projectStatus);
  const source = salesSource(context.agreement, offer.sourceKey);
  // `salesSource` found a source, so there is an agreement.
  const currency = context.agreement!.currency;
  if (offer.currency !== null && offer.currency !== currency) {
    throw new InvalidState(
      'currency_changed',
      `This offer sold in ${offer.currency.toUpperCase()}, and the terms are in ` +
        `${currency.toUpperCase()} now. Write a new offer to sell in ${currency.toUpperCase()}.`,
    );
  }
  const holds: SalesLock = { currency, sourceKeys: [source.key] };
  if (context.openTerms !== null && salesLockBreaks(context.openTerms, holds).length > 0) {
    throw new InvalidState(
      'open_terms_conflict',
      'The terms proposal still open changes the currency or the source this offer sells under. ' +
        'Settle it first, then put the offer on sale.',
    );
  }
  return {
    ...offer,
    status: 'active',
    sourceKey: source.key,
    currency,
    activatedAt: context.at,
    archivedAt: null,
    version: offer.version + 1,
    updatedAt: context.at,
  };
}

/**
 * What the offers on sale hold every later version of the terms to (#144): their currency, and
 * their sources, paid through Troupe. None while nothing is on sale.
 */
export function salesLock(offers: readonly Offer[]): SalesLock | null {
  const onSale = offers.filter(({ status }) => status === 'active');
  const currency = onSale.find((offer) => offer.currency !== null)?.currency ?? null;
  if (currency === null) return null;
  const keys = onSale.flatMap(({ sourceKey }) => (sourceKey === null ? [] : [sourceKey]));
  return { currency, sourceKeys: [...new Set(keys)] };
}

/** The agreement's source paid through Troupe that sales count under. */
function salesSource(
  agreement: Pick<Terms, 'sources'> | null,
  named: string | null,
): RevenueSource {
  const paid = (agreement?.sources ?? []).filter(({ kind }) => kind === 'through_troupe');
  if (named !== null) {
    const source = paid.find(({ key }) => key === named);
    if (source === undefined) {
      throw new InvalidState(
        'sales_not_agreed',
        'The agreement in force has no source paid through Troupe by that key. Name another.',
      );
    }
    return source;
  }
  if (paid.length === 0) {
    throw new InvalidState(
      'sales_not_agreed',
      'The agreement in force lists no revenue source paid through Troupe, such as sales, so ' +
        'nothing can be sold through Troupe.',
    );
  }
  if (paid.length > 1) {
    throw new InvalidState(
      'sales_source_unclear',
      'The agreement lists several sources paid through Troupe. Name the one sales count under.',
    );
  }
  return paid[0]!;
}

/**
 * The offer, off the page: no new Checkout opens for it. One a buyer already opened can still be
 * paid, within the hour it stays open, and that sale counts like any other.
 *
 * @throws InvalidState `offer_archived` when it is archived already
 */
export function archiveOffer(offer: Offer, at: Date): Offer {
  if (offer.status === 'archived') {
    throw new InvalidState('offer_archived', 'The offer is archived already.');
  }
  return {
    ...offer,
    status: 'archived',
    archivedAt: at,
    version: offer.version + 1,
    updatedAt: at,
  };
}

/**
 * Whether Stripe's product and price must be made, or brought in line with the offer, before a
 * Checkout can sell it: an offer on sale that changed since they were.
 */
export function needsSync(offer: Offer): boolean {
  return (
    offer.status === 'active' &&
    (offer.syncedVersion !== offer.version ||
      offer.stripePriceId === null ||
      offer.stripePriceCents !== offer.priceCents)
  );
}

/**
 * Stripe's product for an offer, by an id Troupe chooses: making it again finds the one made,
 * whatever its name is by then, so a retry never makes a second.
 */
export function stripeProductIdOf(offerId: string): string {
  return `troupe_offer_${offerId}`;
}

/**
 * The idempotency key of the price for what an offer charges now. A price never changes in
 * Stripe: a new amount is a new price, and the same amount again finds the one made.
 */
export function priceKeyOf(offer: Pick<Offer, 'id' | 'currency' | 'priceCents'>): string {
  return `offer:${offer.id}:price:${offer.currency ?? 'none'}:${String(offer.priceCents)}`;
}

/**
 * What an offer sold, and what open Checkouts hold of it (#147), in how many each bought. A
 * Checkout holds what it sells until it is paid, or until a while after it expires.
 */
export interface OfferTally {
  readonly sold: number;
  readonly held: number;
}

export const NO_TALLY: OfferTally = { sold: 0, held: 0 };

/** What's left of an offer's limit; null for one without a limit, never below none. */
export function offerLeft(offer: Pick<Offer, 'limit'>, tally: OfferTally): number | null {
  return offer.limit === null ? null : Math.max(0, offer.limit - tally.sold - tally.held);
}

/**
 * Whether `quantity` more fit under the offer's limit.
 *
 * @throws InvalidState `sold_out`, with how many are left in its details
 */
export function assertOfferLeft(
  offer: Pick<Offer, 'title' | 'limit'>,
  tally: OfferTally,
  quantity: number,
): void {
  const left = offerLeft(offer, tally);
  if (left === null || quantity <= left) return;
  throw new InvalidState(
    'sold_out',
    left === 0
      ? `"${offer.title}" has sold out.`
      : `Only ${String(left)} of "${offer.title}" ${left === 1 ? 'is' : 'are'} left.`,
    { details: { left } },
  );
}

/** An offer as the people in the project read it (#147): what sold, and what is left. */
export interface OfferView extends Offer {
  /** How many were paid for. A refund gives none back. */
  readonly sold: number;
  /** How many are left to sell; null without a limit. */
  readonly left: number | null;
}

export function offerView(offer: Offer, tally: OfferTally): OfferView {
  return { ...offer, sold: tally.sold, left: offerLeft(offer, tally) };
}

/** What the project page shows of an offer on sale (#92). */
export interface PageOffer {
  readonly id: string;
  readonly title: string;
  readonly description: string | null;
  readonly priceCents: number;
  readonly currency: Currency;
  /** How many are left to buy (#147); null without a limit. */
  readonly left: number | null;
}

/**
 * The page's offers: those on sale, oldest first.
 *
 * @param tallies what each offer sold and what open Checkouts hold of it, by its id
 */
export function pageOffers(
  offers: readonly Offer[],
  tallies: ReadonlyMap<string, OfferTally>,
): PageOffer[] {
  return offers
    .filter((offer) => offer.status === 'active' && offer.currency !== null)
    .map((offer) => ({
      id: offer.id,
      title: offer.title,
      description: offer.description,
      priceCents: offer.priceCents,
      currency: offer.currency!,
      left: offerLeft(offer, tallies.get(offer.id) ?? NO_TALLY),
    }));
}
