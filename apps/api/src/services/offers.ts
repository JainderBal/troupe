import { refundableCents } from '../domain/collection.js';
import { InvalidState } from '../domain/errors.js';
import { isUuid } from '../domain/ids.js';
import { type Income, PAYMENT_METADATA, paymentMetadata } from '../domain/ledger.js';
import { parseRefCode } from '../domain/memberships.js';
import { z } from 'zod';
import {
  activateOffer,
  archiveOffer,
  assertOfferLeft,
  assertRoomForOffer,
  changeOffer,
  needsSync,
  newOffer,
  NO_TALLY,
  type Offer,
  type OfferInput,
  offerNotFound,
  type OfferPatch,
  type OfferView,
  offerView,
  priceKeyOf,
  SALE_CHECKOUT_MS,
  stripeProductIdOf,
} from '../domain/offers.js';
import {
  abandonPurchase,
  newPurchase,
  parseQuantity,
  type Purchase,
  settlePurchase,
  withCheckout,
} from '../domain/purchases.js';
import { isPageToken, pageNotFound } from '../domain/public-pages.js';
import type { Actor } from '../domain/users.js';
import { assertVersion } from '../domain/versioning.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { JobQueue } from '../ports/jobs.js';
import type { Logger } from '../ports/logger.js';
import type { NewPaymentCheckout, PaymentCheckout, Payments } from '../ports/payments.js';
import type { AgreementRepository } from '../repositories/agreements.js';
import type { IncomeRepository } from '../repositories/ledger.js';
import type { OfferRepository } from '../repositories/offers.js';
import type { MembershipRepository, ProjectRepository } from '../repositories/projects.js';
import type { PurchaseRepository } from '../repositories/purchases.js';
import type { TermsRepository } from '../repositories/terms.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { Authz } from './authz.js';
import type { EventRecorder } from './events.js';
import type { StripeEventHandler } from './stripe-events.js';

/** The job that makes, or brings in line, an offer's product and price in Stripe. */
export const SYNC_OFFER_QUEUE = 'offer.sync';

/** The job that refunds a cancelled project's sales, less Stripe's fee (#144). */
export const REFUND_SALES_QUEUE = 'sales.refund';

/** How many sales the refund reads from the ledger at a time. */
const SALES_PAGE = 100;

/** The metadata Troupe puts on an offer's product, price and Checkouts in Stripe. */
const OFFER_METADATA = {
  projectId: 'troupe_project_id',
  offerId: 'troupe_offer_id',
  purchaseId: 'troupe_purchase_id',
} as const;

export interface OfferServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly authz: Authz;
  readonly offers: OfferRepository;
  /** For the page a buyer's link opens. */
  readonly projects: ProjectRepository;
  /** For the member whose link brought the buyer (#52). */
  readonly memberships: MembershipRepository;
  /** The agreement in force, whose source and currency going on sale takes (#95). */
  readonly agreements: AgreementRepository;
  /** The terms proposal still open, which mustn't undo what going on sale holds (#144). */
  readonly terms: Pick<TermsRepository, 'getOpen'>;
  /** The ledger's record of each sale (#39), which a cancelled project gives back (#144). */
  readonly incomes: Pick<IncomeRepository, 'list'>;
  /** Buyers' purchases (#147): what each offer sold, and what open Checkouts hold of it. */
  readonly purchases: PurchaseRepository;
  /** Null without a Stripe key: then nothing goes on sale, as nobody could pay. */
  readonly payments: Payments | null;
  readonly jobs: Pick<JobQueue, 'enqueue'>;
  readonly events: EventRecorder;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  readonly logger: Logger;
  /** The web app, where buyers come back to the project page. */
  readonly webUrl: string;
}

/** What a buyer asks for on the project page. */
export interface PurchaseInput {
  readonly offerId: string;
  /** How many they buy (#147), from 1 to 10; 1 when left out. */
  readonly quantity?: number;
  /** The ref code of the member whose link brought them (#52), if one did. */
  readonly ref?: string | null;
}

function stripeOff(): InvalidState {
  return new InvalidState(
    'stripe_off',
    'Payments are off: STRIPE_SECRET_KEY is not set, so nothing can be sold.',
  );
}

type OfferEvent = 'offer.created' | 'offer.updated' | 'offer.activated' | 'offer.archived';

/**
 * Selling from the project's page (#38, #144). Owners write a project's offers and put them on
 * sale while its page is open; everyone who works in it reads them. A job makes each offer's
 * product and price in Stripe, and buyers pay through Stripe's Checkout from the project page,
 * through a member's link or none. The payment carries Troupe's tags, so the ledger records it as
 * income of the offer's source with the link's ref code (#39), and the next payout splits it
 * (#40). A project cancelled before it ships gives every sale back, less Stripe's fee.
 */
export class OfferService {
  readonly #deps: OfferServiceDeps;

  constructor(deps: OfferServiceDeps) {
    this.#deps = deps;
  }

  #payments(): Payments {
    if (this.#deps.payments === null) throw stripeOff();
    return this.#deps.payments;
  }

  #outsideUnit(method: string): void {
    if (this.#deps.unitOfWork.isActive()) {
      throw new Error(`OfferService.${method} calls Stripe, so it runs outside a unit.`);
    }
  }

  /**
   * The project's offers, archived ones included, oldest first, each with what it sold and what
   * is left of its limit (#147).
   *
   * @throws NotFound `project_not_found`
   * @throws Forbidden `not_allowed` for someone still joining the project
   */
  async list(actor: Actor, projectId: string): Promise<OfferView[]> {
    const { authz, offers, purchases, clock } = this.#deps;
    await authz.require(actor, projectId, 'offer.read');
    const [projectOffers, tallies] = await Promise.all([
      offers.list(projectId),
      purchases.tally(projectId, clock.now()),
    ]);
    return projectOffers.map((offer) => offerView(offer, tallies.get(offer.id) ?? NO_TALLY));
  }

  /**
   * One of the project's offers, with what it sold and what is left of its limit (#147).
   *
   * @throws NotFound `project_not_found` or `offer_not_found`
   * @throws Forbidden `not_allowed` for someone still joining the project
   */
  async get(actor: Actor, projectId: string, offerId: string): Promise<OfferView> {
    await this.#deps.authz.require(actor, projectId, 'offer.read');
    return this.#view(await this.#offerOf(projectId, offerId));
  }

  /** The offer with what it sold and what is left of its limit now. */
  async #view(offer: Offer): Promise<OfferView> {
    const { purchases, clock } = this.#deps;
    const tally = (await purchases.tally(offer.projectId, clock.now())).get(offer.id);
    return offerView(offer, tally ?? NO_TALLY);
  }

  async #offerOf(projectId: string, offerId: string, forUpdate = false): Promise<Offer> {
    const offer = isUuid(offerId) ? await this.#deps.offers.get(offerId, { forUpdate }) : null;
    if (offer?.projectId !== projectId) throw offerNotFound();
    return offer;
  }

  /**
   * Writes a new offer, a draft, as an owner, in the web app.
   *
   * @throws Forbidden `not_allowed` for anyone but an owner, `agent_not_allowed` for an agent
   * @throws InvalidState `project_cancelled`, or `too_many_offers` once the project has 50
   * @throws Validation `offer_invalid`
   */
  async create(actor: Actor, projectId: string, input: OfferInput): Promise<OfferView> {
    const { unitOfWork, authz, offers, ids, clock, logger } = this.#deps;
    const offer = await unitOfWork.run(async () => {
      // The project's lock makes offers being written at once take turns, so none goes past 50.
      const { project } = await authz.require(actor, projectId, 'offer.edit', { forUpdate: true });
      assertRoomForOffer((await offers.list(projectId)).length);
      const created = newOffer({ id: ids.next(), projectId, createdBy: actor.userId }, input, {
        projectStatus: project.status,
        at: clock.now(),
      });
      await offers.insert(created);
      await this.#record('offer.created', actor, created);
      return created;
    });
    logger.info({ projectId, offerId: offer.id }, 'offer created');
    return this.#view(offer);
  }

  /**
   * Changes an offer, as an owner, as of the version in If-Match: its words, price and landing
   * link at any time, so new Checkouts take them, and its source while it is off sale. The same
   * fields again change nothing.
   *
   * @throws Forbidden `not_allowed` for anyone but an owner, `agent_not_allowed` for an agent
   * @throws NotFound `offer_not_found`
   * @throws PreconditionFailed `stale_version`
   * @throws InvalidState `project_cancelled`, or `offer_on_sale` for a new source while on sale
   * @throws Validation `offer_invalid`
   */
  async update(
    actor: Actor,
    projectId: string,
    offerId: string,
    patch: OfferPatch,
    expectedVersion: number,
  ): Promise<OfferView> {
    const { unitOfWork, authz, offers, clock, logger } = this.#deps;
    const { offer, changed } = await unitOfWork.run(async () => {
      const { project } = await authz.require(actor, projectId, 'offer.edit');
      const current = await this.#offerOf(projectId, offerId, true);
      assertVersion(current.version, expectedVersion, 'offer');
      const next = changeOffer(current, patch, { projectStatus: project.status, at: clock.now() });
      if (next === current) return { offer: current, changed: false };
      await offers.update(next);
      await this.#record('offer.updated', actor, next);
      if (needsSync(next)) await this.#enqueueSync(next);
      return { offer: next, changed: true };
    });
    if (changed) logger.info({ projectId, offerId }, 'offer changed');
    return this.#view(offer);
  }

  /**
   * Puts an offer on sale, as an owner, as of the version in If-Match: a draft, or one archived,
   * before the project is done or after. It takes an agreement that lists a source paid through
   * Troupe, and a Stripe key. A job then makes its product and price in Stripe; a buyer who comes
   * first has them made at once.
   *
   * @throws Forbidden `not_allowed` for anyone but an owner, `agent_not_allowed` for an agent
   * @throws NotFound `offer_not_found`
   * @throws PreconditionFailed `stale_version`
   * @throws InvalidState `stripe_off`, `offer_on_sale`, `project_cancelled`, `sales_not_agreed`,
   *   `sales_source_unclear`, `currency_changed` or `open_terms_conflict`
   */
  async activate(
    actor: Actor,
    projectId: string,
    offerId: string,
    expectedVersion: number,
  ): Promise<OfferView> {
    const { unitOfWork, authz, offers, agreements, terms, clock, logger } = this.#deps;
    const offer = await unitOfWork.run(async () => {
      const { project } = await authz.require(actor, projectId, 'offer.activate');
      const current = await this.#offerOf(projectId, offerId, true);
      assertVersion(current.version, expectedVersion, 'offer');
      this.#payments();
      const [agreement, openTerms] = await Promise.all([
        agreements.current(projectId),
        terms.getOpen(projectId),
      ]);
      const active = activateOffer(current, {
        projectStatus: project.status,
        agreement,
        openTerms,
        at: clock.now(),
      });
      await offers.update(active);
      await this.#record('offer.activated', actor, active);
      await this.#enqueueSync(active);
      return active;
    });
    logger.info({ projectId, offerId }, 'offer on sale');
    return this.#view(offer);
  }

  /**
   * Takes an offer off the page, as an owner, as of the version in If-Match: no new Checkout
   * opens for it. One a buyer opened before still takes their payment while it stays open.
   *
   * @throws Forbidden `not_allowed` for anyone but an owner, `agent_not_allowed` for an agent
   * @throws NotFound `offer_not_found`
   * @throws PreconditionFailed `stale_version`
   * @throws InvalidState `offer_archived`
   */
  async archive(
    actor: Actor,
    projectId: string,
    offerId: string,
    expectedVersion: number,
  ): Promise<OfferView> {
    const { unitOfWork, authz, offers, clock, logger } = this.#deps;
    const offer = await unitOfWork.run(async () => {
      await authz.require(actor, projectId, 'offer.archive');
      const current = await this.#offerOf(projectId, offerId, true);
      assertVersion(current.version, expectedVersion, 'offer');
      const archived = archiveOffer(current, clock.now());
      await offers.update(archived);
      await this.#record('offer.archived', actor, archived);
      return archived;
    });
    logger.info({ projectId, offerId }, 'offer archived');
    return this.#view(offer);
  }

  /**
   * Makes the offer's product and price in Stripe, or brings them in line with it, when it is on
   * sale and changed since they were (`offer.sync`). Safe to run again, and for an offer that
   * needs nothing: Stripe finds the product by Troupe's id and the price by its key.
   */
  async sync(offerId: string): Promise<void> {
    this.#outsideUnit('sync');
    if (this.#deps.payments === null) return;
    const offer = await this.#deps.offers.get(offerId);
    if (offer === null || !needsSync(offer)) return;
    await this.#sync(offer);
  }

  /**
   * Saves the offer's product, makes a price for what it charges now when Stripe has none, and
   * keeps them, while the offer is still at the version read. Gives back the offer as synced
   * either way: a Checkout sells what the buyer was shown.
   */
  async #sync(offer: Offer): Promise<Offer> {
    const { unitOfWork, offers, logger } = this.#deps;
    const payments = this.#payments();
    const metadata = {
      [OFFER_METADATA.projectId]: offer.projectId,
      [OFFER_METADATA.offerId]: offer.id,
    };
    const productId = stripeProductIdOf(offer.id);
    await payments.saveProduct({ id: productId, name: offer.title, metadata });
    const priced = offer.stripePriceId !== null && offer.stripePriceCents === offer.priceCents;
    const priceId = priced
      ? offer.stripePriceId
      : (
          await payments.createPrice({
            productId,
            currency: offer.currency!,
            amountCents: offer.priceCents,
            metadata,
            idempotencyKey: priceKeyOf(offer),
          })
        ).id;
    const synced: Offer = {
      ...offer,
      stripeProductId: productId,
      stripePriceId: priceId,
      stripePriceCents: offer.priceCents,
      syncedVersion: offer.version,
    };
    const kept = await unitOfWork.run(() => offers.recordSync(synced));
    logger.info(
      { projectId: offer.projectId, offerId: offer.id, version: offer.version, kept },
      kept ? 'offer synced with Stripe' : 'offer changed while syncing with Stripe',
    );
    return synced;
  }

  async #enqueueSync(offer: Offer): Promise<void> {
    await this.#deps.jobs.enqueue(
      SYNC_OFFER_QUEUE,
      { offerId: offer.id },
      { key: `offer-sync:${offer.id}:${String(offer.version)}` },
    );
  }

  /**
   * Opens Stripe's Checkout for `quantity` of an offer on sale on the page, for anyone with its
   * link, no sign-in needed (#38, #147). The offer's lock makes buyers take turns: what sold and
   * what open Checkouts hold must leave room for `quantity` under its limit, and the purchase
   * then holds it until its Checkout is paid or expires. Buyers give Stripe their email and card
   * there; Troupe never sees the card. A ref code that is a member's credits them with the sale
   * (#52); any other is dropped. Once paid, buyers land on the offer's thank-you link, or back on
   * the page. A buyer who comes before the offer's product and price are made in Stripe has them
   * made at once. The Checkout's link is never kept or logged.
   *
   * @throws NotFound `page_not_found` for a link that opens no page, `offer_not_found` for an
   *   offer not on sale on it
   * @throws Validation `purchase_invalid` for a quantity that isn't from 1 to 10
   * @throws InvalidState `sold_out` when fewer are left, `stripe_off` without a Stripe key
   */
  async buy(pageToken: string, input: PurchaseInput): Promise<{ readonly checkoutUrl: string }> {
    this.#outsideUnit('buy');
    const { unitOfWork, projects, offers, purchases, memberships, ids, clock, logger } = this.#deps;
    const quantity = parseQuantity(input.quantity);
    const project = isPageToken(pageToken) ? await projects.getByPageToken(pageToken) : null;
    if (project?.pageStatus !== 'open') throw pageNotFound();
    const found = isUuid(input.offerId) ? await offers.get(input.offerId) : null;
    if (found?.projectId !== project.id || found.status !== 'active') throw offerNotFound();
    const payments = this.#payments();
    const code = parseRefCode(input.ref);
    const referrer = code === null ? null : await memberships.getByRefCode(project.id, code);

    const at = clock.now();
    const { offer: held, purchase } = await unitOfWork.run(async () => {
      const offer = await offers.get(found.id, { forUpdate: true });
      if (offer?.status !== 'active') throw offerNotFound();
      const tally = (await purchases.tally(project.id, at)).get(offer.id) ?? NO_TALLY;
      assertOfferLeft(offer, tally, quantity);
      const opened = newPurchase(
        { id: ids.next(), projectId: project.id, offerId: offer.id },
        quantity,
        at,
        new Date(at.getTime() + SALE_CHECKOUT_MS),
      );
      await purchases.insert(opened);
      return { offer, purchase: opened };
    });

    let checkout: PaymentCheckout;
    try {
      const offer = needsSync(held) ? await this.#sync(held) : held;
      checkout = await payments.createPaymentCheckout(
        this.#saleCheckout(pageToken, project.title, offer, purchase, referrer?.refCode ?? null),
      );
    } catch (error) {
      // Nobody can pay a Checkout Stripe never made: what it held goes back at once.
      await this.#abandon(purchase);
      throw error;
    }
    await unitOfWork.run(async () => {
      const current = await purchases.get(purchase.id, { forUpdate: true });
      if (current === null) return;
      const next = withCheckout(current, checkout, clock.now());
      if (next !== current) await purchases.update(next);
    });
    logger.info(
      {
        projectId: project.id,
        offerId: held.id,
        purchaseId: purchase.id,
        quantity,
        referred: referrer !== null,
      },
      'sale checkout opened',
    );
    return { checkoutUrl: checkout.url };
  }

  /** The Checkout that sells a purchase's quantity of the offer, at its price in Stripe. */
  #saleCheckout(
    pageToken: string,
    projectTitle: string,
    offer: Offer,
    purchase: Purchase,
    refCode: string | null,
  ): NewPaymentCheckout {
    const page = `${this.#deps.webUrl}/p/${pageToken}`;
    return {
      customerId: null,
      amountCents: offer.stripePriceCents!,
      currency: offer.currency!,
      description: `${offer.title}, from ${projectTitle}`,
      priceId: offer.stripePriceId!,
      quantity: purchase.quantity,
      successUrl: offer.thankYouUrl ?? `${page}?bought=${offer.id}`,
      cancelUrl: page,
      expiresAt: purchase.expiresAt,
      metadata: {
        [OFFER_METADATA.projectId]: purchase.projectId,
        [OFFER_METADATA.offerId]: offer.id,
        [OFFER_METADATA.purchaseId]: purchase.id,
      },
      paymentMetadata: paymentMetadata({
        projectId: purchase.projectId,
        kind: 'sale',
        sourceKey: offer.sourceKey!,
        originId: offer.id,
        refCode,
      }),
      idempotencyKey: `purchase:${purchase.id}:checkout`,
    };
  }

  /** Gives back what a purchase held when its Checkout was never made. Never throws. */
  async #abandon(purchase: Purchase): Promise<void> {
    const { unitOfWork, purchases, clock, logger } = this.#deps;
    try {
      await unitOfWork.run(async () => {
        const current = await purchases.get(purchase.id, { forUpdate: true });
        if (current === null) return;
        const next = abandonPurchase(current, clock.now());
        if (next !== current) await purchases.update(next);
      });
    } catch (error) {
      // Its hold still ends on its own, a while after the Checkout would have expired.
      logger.error({ err: error, purchaseId: purchase.id }, 'purchase not given up');
    }
  }

  /**
   * Settles a purchase as its Checkout ended (#147): paid, which counts as sold, or expired, which
   * gives back what it held. It reads the Checkout back from Stripe and checks that it is the
   * purchase's own, so a stale or misdirected event changes nothing. A purchase settles once:
   * running it again changes nothing.
   *
   * @throws InvalidState `stripe_off` without a Stripe key
   */
  async syncPurchase(purchaseId: string, sessionId: string): Promise<void> {
    this.#outsideUnit('syncPurchase');
    if (!isUuid(purchaseId)) return;
    const { unitOfWork, purchases, clock, logger } = this.#deps;
    const checkout = await this.#payments().retrievePaymentCheckout(sessionId);
    if (checkout?.metadata[OFFER_METADATA.purchaseId] !== purchaseId) {
      logger.warn({ purchaseId }, 'purchase not settled: the Checkout is not its own');
      return;
    }
    const settled = await unitOfWork.run(async () => {
      const current = await purchases.get(purchaseId, { forUpdate: true });
      if (current === null) return null;
      const next = settlePurchase(current, checkout, clock.now());
      if (next === current) return null;
      await purchases.update(next);
      return next;
    });
    if (settled !== null) {
      logger.info(
        { purchaseId, offerId: settled.offerId, status: settled.status },
        'purchase settled',
      );
    }
  }

  /**
   * Gives back every sale of a cancelled project (#144): what each buyer paid, less the share of
   * it Stripe kept as its fee, less anything already given back. Troupe never pays Stripe's fees.
   * The fee comes from the ledger's record of the payment (#39), so a sale whose fee the ledger
   * hasn't recorded waits, and the job runs again for it; a disputed payment is the bank's to
   * settle, so it is left alone. Safe to run again: each refund's key names the sale and its
   * amount, and Stripe never gives back more than is left of a payment. A project that isn't
   * cancelled gives nothing back.
   *
   * @throws while the ledger hasn't recorded the fee of a sale still owed, so that it runs again
   */
  async refundSales(projectId: string): Promise<void> {
    this.#outsideUnit('refundSales');
    const { projects, payments, logger } = this.#deps;
    const project = await projects.get(projectId);
    if (project?.status !== 'cancelled' || payments === null) return;
    let refunded = 0;
    const waiting: string[] = [];
    for await (const income of this.#sales(projectId)) {
      if (income.disputeStatus !== null) {
        logger.warn(
          { projectId, incomeId: income.id },
          'sale not refunded: its payment is disputed',
        );
        continue;
      }
      if (income.settlement === null) {
        waiting.push(income.id);
        continue;
      }
      const amountCents = refundableCents({
        amountCents: income.amountCents,
        refundedCents: income.refundedCents,
        grossCents: income.settlement.grossCents,
        feeCents: income.settlement.feeCents,
      });
      if (amountCents === 0) continue;
      await payments.refundPayment({
        paymentIntentId: income.paymentIntentId,
        amountCents,
        metadata: {
          [PAYMENT_METADATA.projectId]: projectId,
          [PAYMENT_METADATA.originId]: income.originId ?? '',
        },
        idempotencyKey: `sale:${income.id}:refund:${String(amountCents)}`,
      });
      refunded += 1;
    }
    logger.info({ projectId, refunded, waiting: waiting.length }, 'sales refunded');
    if (waiting.length > 0) {
      throw new Error(
        `${String(waiting.length)} sales of project ${projectId} wait for the ledger to record ` +
          'what Stripe kept of them.',
      );
    }
  }

  /** Every sale of the project in the ledger, a page at a time, newest first. */
  async *#sales(projectId: string): AsyncGenerator<Income> {
    let before: Income | undefined;
    for (;;) {
      const page = await this.#deps.incomes.list(projectId, {
        from: null,
        to: null,
        kind: 'sale',
        sourceKey: null,
        refCode: null,
        before: before === undefined ? null : { createdAt: before.paidAt, id: before.id },
        limit: SALES_PAGE,
      });
      yield* page;
      if (page.length < SALES_PAGE) return;
      before = page.at(-1);
    }
  }

  async #record(type: OfferEvent, actor: Actor, offer: Offer): Promise<void> {
    await this.#deps.events.record({
      type,
      projectId: offer.projectId,
      actor,
      audience: { kind: 'members' },
      payload: {
        offerId: offer.id,
        version: offer.version,
        title: offer.title,
        ...(type === 'offer.activated'
          ? { priceCents: offer.priceCents, currency: offer.currency }
          : {}),
      },
    });
  }
}

const saleCheckout = z.looseObject({
  data: z.looseObject({
    object: z.looseObject({
      id: z.string(),
      mode: z.string().optional(),
      metadata: z.record(z.string(), z.string()).nullable().optional(),
    }),
  }),
});

/**
 * What selling does with Stripe's events (#147): a buyer's Checkout that completed or expired
 * settles its purchase. Checkouts that are no purchase's are left alone.
 */
export function offerEventHandlers(offers: OfferService): StripeEventHandler[] {
  return [
    {
      name: 'offers.purchases',
      types: ['checkout.session.completed', 'checkout.session.expired'],
      handle: async (event) => {
        if (event.endpoint !== 'platform') return;
        const session = saleCheckout.parse(event.payload).data.object;
        const purchaseId = session.metadata?.[OFFER_METADATA.purchaseId];
        if (session.mode !== 'payment' || purchaseId === undefined) return;
        await offers.syncPurchase(purchaseId, session.id);
      },
    },
  ];
}
