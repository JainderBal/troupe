import { InvalidState } from '../domain/errors.js';
import { isUuid } from '../domain/ids.js';
import { paymentMetadata } from '../domain/ledger.js';
import { parseRefCode } from '../domain/memberships.js';
import {
  activateOffer,
  archiveOffer,
  assertRoomForOffer,
  changeOffer,
  needsSync,
  newOffer,
  type Offer,
  type OfferInput,
  offerNotFound,
  type OfferPatch,
  priceKeyOf,
  SALE_CHECKOUT_MS,
  stripeProductIdOf,
} from '../domain/offers.js';
import { isPageToken, pageNotFound } from '../domain/public-pages.js';
import type { Actor } from '../domain/users.js';
import { assertVersion } from '../domain/versioning.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { JobQueue } from '../ports/jobs.js';
import type { Logger } from '../ports/logger.js';
import type { Payments } from '../ports/payments.js';
import type { AgreementRepository } from '../repositories/agreements.js';
import type { OfferRepository } from '../repositories/offers.js';
import type { MembershipRepository, ProjectRepository } from '../repositories/projects.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { Authz } from './authz.js';
import type { EventRecorder } from './events.js';

/** The job that makes, or brings in line, an offer's product and price in Stripe. */
export const SYNC_OFFER_QUEUE = 'offer.sync';

/** The metadata Troupe puts on an offer's product, price and Checkouts in Stripe. */
const OFFER_METADATA = { projectId: 'troupe_project_id', offerId: 'troupe_offer_id' } as const;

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
 * Selling the finished thing (#38). Owners write a done project's offers and put them on sale;
 * everyone who works in it reads them. A job makes each offer's product and price in Stripe, and
 * buyers pay through Stripe's Checkout from the project page, through a member's link or none.
 * The payment carries Troupe's tags, so the ledger records it as income of the offer's source
 * with the link's ref code (#39), and the next payout splits it (#40).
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
   * The project's offers, archived ones included, oldest first.
   *
   * @throws NotFound `project_not_found`
   * @throws Forbidden `not_allowed` for someone still joining the project
   */
  async list(actor: Actor, projectId: string): Promise<Offer[]> {
    await this.#deps.authz.require(actor, projectId, 'offer.read');
    return this.#deps.offers.list(projectId);
  }

  /**
   * One of the project's offers.
   *
   * @throws NotFound `project_not_found` or `offer_not_found`
   * @throws Forbidden `not_allowed` for someone still joining the project
   */
  async get(actor: Actor, projectId: string, offerId: string): Promise<Offer> {
    await this.#deps.authz.require(actor, projectId, 'offer.read');
    return this.#offerOf(projectId, offerId);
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
  async create(actor: Actor, projectId: string, input: OfferInput): Promise<Offer> {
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
    return offer;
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
  ): Promise<Offer> {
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
    return offer;
  }

  /**
   * Puts an offer on sale, as an owner, as of the version in If-Match: a draft, or one archived.
   * It takes a done project whose agreement lists a source paid through Troupe, and a Stripe key.
   * A job then makes its product and price in Stripe; a buyer who comes first has them made at
   * once.
   *
   * @throws Forbidden `not_allowed` for anyone but an owner, `agent_not_allowed` for an agent
   * @throws NotFound `offer_not_found`
   * @throws PreconditionFailed `stale_version`
   * @throws InvalidState `stripe_off`, `offer_on_sale`, `project_cancelled`, `project_not_done`,
   *   `sales_not_agreed` or `sales_source_unclear`
   */
  async activate(
    actor: Actor,
    projectId: string,
    offerId: string,
    expectedVersion: number,
  ): Promise<Offer> {
    const { unitOfWork, authz, offers, agreements, clock, logger } = this.#deps;
    const offer = await unitOfWork.run(async () => {
      const { project } = await authz.require(actor, projectId, 'offer.activate');
      const current = await this.#offerOf(projectId, offerId, true);
      assertVersion(current.version, expectedVersion, 'offer');
      this.#payments();
      const active = activateOffer(current, {
        projectStatus: project.status,
        agreement: await agreements.current(projectId),
        at: clock.now(),
      });
      await offers.update(active);
      await this.#record('offer.activated', actor, active);
      await this.#enqueueSync(active);
      return active;
    });
    logger.info({ projectId, offerId }, 'offer on sale');
    return offer;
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
  ): Promise<Offer> {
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
    return offer;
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
   * Opens Stripe's Checkout for an offer on sale, from the page a link opens, for anyone, no
   * sign-in needed. Buyers give Stripe their email and card there; Troupe never sees the card. A
   * ref code that is a member's credits them with the sale (#52); any other is dropped. Once
   * paid, buyers land on the offer's thank-you link, or back on the page.
   *
   * @throws NotFound `page_not_found` for a link that opens no page, `offer_not_found` for an
   *   offer that isn't on sale on it
   * @throws InvalidState `stripe_off`
   */
  async buy(pageToken: string, input: PurchaseInput): Promise<{ readonly checkoutUrl: string }> {
    this.#outsideUnit('buy');
    const { projects, offers, memberships, ids, clock, logger, webUrl } = this.#deps;
    const project = isPageToken(pageToken) ? await projects.getByPageToken(pageToken) : null;
    if (project?.pageStatus !== 'open') throw pageNotFound();
    const found = isUuid(input.offerId) ? await offers.get(input.offerId) : null;
    if (found?.projectId !== project.id || found.status !== 'active') throw offerNotFound();
    const payments = this.#payments();
    const offer = needsSync(found) ? await this.#sync(found) : found;
    const code = parseRefCode(input.ref);
    const referrer = code === null ? null : await memberships.getByRefCode(project.id, code);

    const page = `${webUrl}/p/${pageToken}`;
    const checkout = await payments.createPaymentCheckout({
      customerId: null,
      amountCents: offer.stripePriceCents!,
      currency: offer.currency!,
      description: `${offer.title}, from ${project.title}`,
      priceId: offer.stripePriceId!,
      successUrl: offer.thankYouUrl ?? `${page}?bought=${offer.id}`,
      cancelUrl: page,
      expiresAt: new Date(clock.now().getTime() + SALE_CHECKOUT_MS),
      metadata: {
        [OFFER_METADATA.projectId]: project.id,
        [OFFER_METADATA.offerId]: offer.id,
      },
      paymentMetadata: paymentMetadata({
        projectId: project.id,
        kind: 'sale',
        sourceKey: offer.sourceKey!,
        originId: offer.id,
        refCode: referrer?.refCode ?? null,
      }),
      idempotencyKey: `sale:${ids.next()}:checkout`,
    });
    logger.info(
      { projectId: project.id, offerId: offer.id, referred: referrer !== null },
      'sale checkout opened',
    );
    return { checkoutUrl: checkout.url };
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
