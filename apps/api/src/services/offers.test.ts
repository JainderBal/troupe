import { beforeEach, describe, expect, it } from 'vitest';
import { Forbidden, InvalidState, NotFound, PreconditionFailed } from '../domain/errors.js';
import { type Income, paymentMetadata } from '../domain/ledger.js';
import { MAX_OFFERS, type Offer, type OfferInput, type OfferView } from '../domain/offers.js';
import type { Project } from '../domain/projects.js';
import type { Actor } from '../domain/users.js';
import { registerJobs } from '../jobs/definition.js';
import { refundSalesJob, syncOfferJob } from '../jobs/offers.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import type { StoredStripeEvent } from '../repositories/stripe-events.js';
import { checkoutIdOf, pageTokenOf } from '../testing/campaigns.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { stubJobServices } from '../testing/jobs.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { cardFee, checkoutEvent, FakePayments } from '../testing/payments.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { TEST_WEB_ORIGIN } from '../testing/web-origin.js';
import { offerEventHandlers } from './offers.js';

const HOUR = 60 * 60_000;
const COURSE: OfferInput = {
  title: 'The editing course',
  description: 'Six lessons, one short film.',
  priceCents: 4_900,
};

describe('OfferService', () => {
  let clock: FixedClock;
  let logger: MemoryLogger;
  let ids: SequentialIds;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  let stripe: FakePayments;
  /** Owns the project. */
  let ada: Actor;
  /** A member, whose link brings buyers. */
  let grace: Actor;
  let project: Project;
  let pageToken: string;
  /** The terms' source paid through Troupe: course sales. */
  let salesKey: string;
  let graceCode: string;

  beforeEach(async () => {
    clock = new FixedClock('2026-12-10T10:00:00.000Z');
    logger = new MemoryLogger();
    ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    stripe = new FakePayments();
    memory = createMemoryProjects(identity, { clock, ids, logger }, { payments: stripe });
    [ada, grace] = [await signIn('ada'), await signIn('grace')];
    ({ project } = await memory.projects.create(ada, {
      title: 'Night Market',
      description: 'A short film shot across two channels.',
    }));
    await addMember(memory, project.id, grace.userId);
    salesKey = await agree([{ label: 'Course sales', kind: 'through_troupe' }]);
    await memory.lifecycle.activate(ada, project.id);
    pageToken = pageTokenOf((await memory.pages.open(ada, project.id)).url);
    graceCode = (await memory.membershipRepository.get(project.id, grace.userId))!.refCode;
    await registerJobs(
      memory.offerJobs,
      [syncOfferJob, refundSalesJob],
      stubJobServices({ offers: memory.offers }),
    );
    await registerJobs(
      memory.ledgerJobs,
      [refundSalesJob],
      stubJobServices({ offers: memory.offers }),
    );
    stripe.calls.length = 0;
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  const agent = (actor: Actor): Actor => ({ ...actor, via: 'claude_code' });

  /**
   * Ada proposes even terms that list `sources` besides each member's own channels, and Grace
   * accepts. Gives the key of the first source.
   */
  async function agree(
    sources: readonly { readonly label: string; readonly kind: 'through_troupe' | 'kept' }[],
  ): Promise<string> {
    const proposal = await memory.terms.propose(ada, project.id, {
      deliverables: [],
      split: [
        { userId: ada.userId, bps: 5_000 },
        { userId: grace.userId, bps: 5_000 },
      ],
      sources,
    });
    await memory.terms.accept(grace, project.id, proposal.version);
    const agreement = await memory.agreementRepository.current(project.id);
    const first = agreement?.sources.find(({ label }) => label === sources[0]?.label);
    if (first === undefined) throw new Error('The terms list no such source.');
    return first.key;
  }

  async function complete(): Promise<void> {
    await memory.lifecycle.complete(ada, project.id);
  }

  /** Ada writes `input` as a draft. */
  function draft(input: OfferInput = COURSE): Promise<Offer> {
    return memory.offers.create(ada, project.id, input);
  }

  /** Ada writes the course and puts it on sale while the project is under way; the job makes it in Stripe. */
  async function onSale(input: OfferInput = COURSE): Promise<Offer> {
    const written = await draft(input);
    await memory.offers.activate(ada, project.id, written.id, written.version);
    expect(await memory.offerJobs.drain()).toMatchObject({ completed: 1, failed: 0 });
    return (await memory.offerRepository.get(written.id))!;
  }

  async function stored(offer: Offer): Promise<Offer> {
    return (await memory.offerRepository.get(offer.id))!;
  }

  function events(type: string) {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()]
      .filter((event) => event.type === type)
      .map(({ actorId, via, audience, payload }) => ({ actorId, via, audience, payload }));
  }

  /** A buyer opens Stripe's Checkout for `quantity` of the offer from the page, through `ref`'s link. */
  async function buy(offer: Offer, ref?: string | null, quantity?: number) {
    const { checkoutUrl } = await memory.offers.buy(pageToken, {
      offerId: offer.id,
      ref,
      ...(quantity === undefined ? {} : { quantity }),
    });
    return stripe.paymentCheckout(checkoutIdOf(checkoutUrl));
  }

  /** The offer as kept, without what the people in the project read of its sales. */
  function bare({ sold: _sold, left: _left, ...offer }: OfferView): Offer {
    return offer;
  }

  describe('writing offers', () => {
    it('writes drafts as an owner, before the project is done, for everyone in it to read', async () => {
      const offer = await draft({ ...COURSE, thankYouUrl: 'https://example.com/course/welcome' });

      expect(offer).toMatchObject({
        projectId: project.id,
        status: 'draft',
        title: 'The editing course',
        priceCents: 4_900,
        thankYouUrl: 'https://example.com/course/welcome',
        sourceKey: null,
        currency: null,
        version: 1,
        createdBy: ada.userId,
      });
      expect(await memory.offers.list(grace, project.id)).toEqual([offer]);
      expect(await memory.offers.get(agent(grace), project.id, offer.id)).toEqual(offer);
      expect(events('offer.created')).toEqual([
        {
          actorId: ada.userId,
          via: 'web',
          audience: { kind: 'members' },
          payload: { offerId: offer.id, version: 1, title: 'The editing course' },
        },
      ]);
      // Writing one asks nothing of Stripe: only going on sale does.
      expect(stripe.calls).toEqual([]);
    });

    it('lets only owners write offers, never anyone’s Claude Code', async () => {
      await expect(draft()).resolves.toBeDefined();
      for (const [actor, code] of [
        [grace, 'not_allowed'],
        [agent(ada), 'agent_not_allowed'],
      ] as const) {
        const refused = memory.offers.create(actor, project.id, COURSE);
        await expect(refused).rejects.toBeInstanceOf(Forbidden);
        await expect(refused).rejects.toMatchObject({ code });
      }
      const alan = await signIn('alan');
      await addMember(memory, project.id, alan.userId, 'joining');
      await expect(memory.offers.list(alan, project.id)).rejects.toMatchObject({
        code: 'not_allowed',
      });
      const linus = await signIn('linus');
      await expect(memory.offers.list(linus, project.id)).rejects.toMatchObject({
        code: 'project_not_found',
      });
    });

    it('finds an offer only in its own project', async () => {
      const offer = await draft();
      const { project: other } = await memory.projects.create(ada, { title: 'Autumn' });
      for (const [projectId, offerId] of [
        [other.id, offer.id],
        [project.id, '00000000-0000-7000-8000-00000000dead'],
        [project.id, 'not-an-id'],
      ] as const) {
        const missing = memory.offers.get(ada, projectId, offerId);
        await expect(missing).rejects.toBeInstanceOf(NotFound);
        await expect(missing).rejects.toMatchObject({ code: 'offer_not_found' });
      }
    });

    it('changes an offer as of its version, and the same fields again change nothing', async () => {
      const offer = await draft();
      const stale = memory.offers.update(ada, project.id, offer.id, { priceCents: 5_900 }, 2);
      await expect(stale).rejects.toBeInstanceOf(PreconditionFailed);
      await expect(stale).rejects.toMatchObject({ code: 'stale_version' });

      const changed = await memory.offers.update(
        ada,
        project.id,
        offer.id,
        { priceCents: 5_900, description: null },
        1,
      );
      expect(changed).toMatchObject({ priceCents: 5_900, description: null, version: 2 });
      expect(
        await memory.offers.update(ada, project.id, offer.id, { title: ' The editing course ' }, 2),
      ).toEqual(changed);
      expect(events('offer.updated')).toHaveLength(1);
      // A draft is nowhere in Stripe yet.
      expect(memory.offerJobs.jobs).toEqual([]);
    });

    it(`keeps a project at ${String(MAX_OFFERS)} offers, archived ones included`, async () => {
      for (let n = 1; n <= MAX_OFFERS; n += 1) {
        const offer = await draft({ title: `Offer ${String(n)}`, priceCents: 100 * n });
        if (n === 1) await memory.offers.archive(ada, project.id, offer.id, offer.version);
      }
      const another = draft({ title: 'One more', priceCents: 100 });
      await expect(another).rejects.toBeInstanceOf(InvalidState);
      await expect(another).rejects.toMatchObject({ code: 'too_many_offers' });
    });

    it('writes none in a cancelled project', async () => {
      const offer = await draft();
      const current = await memory.projectRepository.get(project.id);
      await memory.unitOfWork.run(() =>
        memory.projectRepository.update({ ...current!, status: 'cancelled' }),
      );
      await expect(draft()).rejects.toMatchObject({ code: 'project_cancelled' });
      await expect(
        memory.offers.update(ada, project.id, offer.id, { priceCents: 100 }, 1),
      ).rejects.toMatchObject({ code: 'project_cancelled' });
      await expect(memory.offers.activate(ada, project.id, offer.id, 1)).rejects.toMatchObject({
        code: 'project_cancelled',
      });
    });
  });

  describe('going on sale', () => {
    it('goes on sale while the project is under way, as an owner only (#144)', async () => {
      const offer = await draft();
      for (const actor of [grace, agent(ada)]) {
        await expect(
          memory.offers.activate(actor, project.id, offer.id, offer.version),
        ).rejects.toBeInstanceOf(Forbidden);
      }
      expect((await memory.projectRepository.get(project.id))?.status).toBe('active');
      const active = await memory.offers.activate(ada, project.id, offer.id, offer.version);
      expect(active).toMatchObject({ status: 'active', sourceKey: salesKey, currency: 'usd' });
    });

    it('waits for an open terms proposal that would drop its source to be settled', async () => {
      const offer = await draft();
      await memory.terms.propose(ada, project.id, {
        deliverables: [],
        split: [
          { userId: ada.userId, bps: 5_000 },
          { userId: grace.userId, bps: 5_000 },
        ],
        sources: [{ label: 'Course sales, kept', kind: 'kept' }],
      });
      await expect(
        memory.offers.activate(ada, project.id, offer.id, offer.version),
      ).rejects.toMatchObject({ code: 'open_terms_conflict' });
    });

    it('holds later terms to its currency and source while it is on sale', async () => {
      const offer = await onSale();
      const split = [
        { userId: ada.userId, bps: 5_000 },
        { userId: grace.userId, bps: 5_000 },
      ];
      const agreed = (await memory.agreementRepository.current(project.id))!;
      const kept = agreed.sources.map(({ key, label, kind, receiverId }) => ({
        key,
        label,
        kind,
        receiverId,
      }));
      const inEuros = { deliverables: [], split, sources: kept, currency: 'eur' };
      const basedOnVersion = agreed.proposalVersion;
      await expect(
        memory.terms.propose(ada, project.id, { ...inEuros, basedOnVersion }),
      ).rejects.toMatchObject({
        code: 'terms_invalid',
        fieldErrors: [expect.objectContaining({ path: 'currency', code: 'currency_locked' })],
      });
      await expect(
        memory.terms.propose(ada, project.id, {
          deliverables: [],
          split,
          sources: [{ label: 'Course sales, kept', kind: 'kept' }],
        }),
      ).rejects.toMatchObject({
        code: 'terms_invalid',
        fieldErrors: [expect.objectContaining({ path: 'sources', code: 'source_locked' })],
      });

      // Off the page, the terms are free to move again.
      await memory.offers.archive(ada, project.id, offer.id, offer.version);
      await expect(
        memory.terms.propose(ada, project.id, { ...inEuros, basedOnVersion }),
      ).resolves.toMatchObject({ currency: 'eur' });
    });

    it("goes on sale under the terms' source in their currency, and makes its product and price in Stripe once", async () => {
      await complete();
      const offer = await draft();
      const active = await memory.offers.activate(ada, project.id, offer.id, offer.version);

      expect(active).toMatchObject({
        status: 'active',
        sourceKey: salesKey,
        currency: 'usd',
        activatedAt: clock.now(),
        version: 2,
      });
      expect(events('offer.activated')).toEqual([
        {
          actorId: ada.userId,
          via: 'web',
          audience: { kind: 'members' },
          payload: {
            offerId: offer.id,
            version: 2,
            title: 'The editing course',
            priceCents: 4_900,
            currency: 'usd',
          },
        },
      ]);
      expect(await memory.offerJobs.drain()).toMatchObject({ completed: 1, failed: 0 });

      const productId = `troupe_offer_${offer.id}`;
      const metadata = { troupe_project_id: project.id, troupe_offer_id: offer.id };
      expect([...stripe.products.values()]).toEqual([
        { id: productId, name: 'The editing course', metadata },
      ]);
      const [price] = [...stripe.prices.values()];
      expect(stripe.prices.size).toBe(1);
      expect(price).toMatchObject({ productId, currency: 'usd', amountCents: 4_900, metadata });
      expect(await stored(offer)).toEqual({
        ...bare(active),
        stripeProductId: productId,
        stripePriceId: price!.id,
        stripePriceCents: 4_900,
        syncedVersion: 2,
      });

      // In line with Stripe, it asks nothing more of it.
      stripe.calls.length = 0;
      await memory.offers.sync(offer.id);
      expect(stripe.calls).toEqual([]);
    });

    it('takes the source the offer names when the terms list several paid through Troupe', async () => {
      const ticketsKey = await agree([
        { label: 'Screening tickets', kind: 'through_troupe' },
        { label: 'Course sales', kind: 'through_troupe' },
      ]);
      await complete();
      const offer = await draft();
      const unclear = memory.offers.activate(ada, project.id, offer.id, 1);
      await expect(unclear).rejects.toMatchObject({ code: 'sales_source_unclear' });
      const named = await memory.offers.update(
        ada,
        project.id,
        offer.id,
        { sourceKey: ticketsKey },
        1,
      );
      expect(await memory.offers.activate(ada, project.id, offer.id, named.version)).toMatchObject({
        status: 'active',
        sourceKey: ticketsKey,
      });
    });

    it('needs a source paid through Troupe in the terms, and a Stripe key', async () => {
      await agree([{ label: 'Ad revenue', kind: 'kept' }]);
      await complete();
      const offer = await draft();
      const unpaid = memory.offers.activate(ada, project.id, offer.id, 1);
      await expect(unpaid).rejects.toMatchObject({ code: 'sales_not_agreed' });

      const off = createMemoryProjects(identity, { clock, ids, logger }, { payments: null });
      await expect(off.offers.activate(ada, project.id, offer.id, 1)).rejects.toMatchObject({
        code: 'stripe_off',
      });
      await expect(off.offers.buy(pageToken, { offerId: offer.id })).rejects.toMatchObject({
        code: 'offer_not_found',
      });
      // Its job does nothing without Stripe.
      await expect(off.offers.sync(offer.id)).resolves.toBeUndefined();
    });

    it("makes nothing twice in Stripe when its answers don't come back", async () => {
      await complete();
      const offer = await draft();
      await memory.offers.activate(ada, project.id, offer.id, 1);
      stripe.lostAnswers.add('saveProduct');
      stripe.lostAnswers.add('createPrice');

      expect(await memory.offerJobs.drain()).toMatchObject({ completed: 0, retried: 1 });
      clock.advance({ minutes: 1 });
      expect(await memory.offerJobs.drain()).toMatchObject({ completed: 0, retried: 1 });
      clock.advance({ minutes: 2 });
      expect(await memory.offerJobs.drain()).toMatchObject({ completed: 1, failed: 0 });

      expect(stripe.products.size).toBe(1);
      expect(stripe.prices.size).toBe(1);
      expect((await stored(offer)).stripePriceId).toBe([...stripe.prices.keys()][0]);
      expect(stripe.calls.filter((call) => call.startsWith('createPrice'))).toHaveLength(2);
    });

    it('sells a new price to new buyers once the owners change it, and renames the product', async () => {
      const offer = await onSale();
      const first = offer.stripePriceId!;

      const changed = await memory.offers.update(
        ada,
        project.id,
        offer.id,
        { title: 'The full editing course', priceCents: 5_900 },
        offer.version,
      );
      expect(await memory.offerJobs.drain()).toMatchObject({ completed: 1 });
      const repriced = await stored(offer);
      expect(repriced).toMatchObject({
        priceCents: 5_900,
        stripePriceCents: 5_900,
        syncedVersion: changed.version,
      });
      expect(repriced.stripePriceId).not.toBe(first);
      expect(stripe.products.get(`troupe_offer_${offer.id}`)?.name).toBe('The full editing course');
      expect(await buy(offer)).toMatchObject({
        amountCents: 5_900,
        priceId: repriced.stripePriceId,
        description: 'The full editing course, from Night Market',
      });

      // Back to the first price: Stripe finds the price it made for it.
      await memory.offers.update(ada, project.id, offer.id, { priceCents: 4_900 }, changed.version);
      await memory.offerJobs.drain();
      expect((await stored(offer)).stripePriceId).toBe(first);
      expect(stripe.prices.size).toBe(2);
    });

    it('keeps no price made for a version the offer has moved on from', async () => {
      const offer = await onSale();
      const changed = await memory.offers.update(
        ada,
        project.id,
        offer.id,
        { priceCents: 5_900 },
        offer.version,
      );
      // The owner changes the price again while Stripe makes the one for $59.
      const createPrice = stripe.createPrice.bind(stripe);
      let raced = false;
      stripe.createPrice = async (input) => {
        const price = await createPrice(input);
        if (!raced) {
          raced = true;
          await memory.offers.update(
            ada,
            project.id,
            offer.id,
            { priceCents: 6_900 },
            changed.version,
          );
        }
        return price;
      };

      await memory.offers.sync(offer.id);
      expect(await stored(offer)).toMatchObject({ priceCents: 6_900, stripePriceCents: 4_900 });
      expect(logger.entries.map(({ message }) => message)).toContain(
        'offer changed while syncing with Stripe',
      );
      // The job its change queued makes the price it needs.
      await memory.offerJobs.drain();
      expect(await stored(offer)).toMatchObject({
        priceCents: 6_900,
        stripePriceCents: 6_900,
        syncedVersion: changed.version + 1,
      });
      expect([...stripe.prices.values()].map(({ amountCents }) => amountCents)).toEqual([
        4_900, 5_900, 6_900,
      ]);
    });
  });

  describe('buying', () => {
    it("opens Stripe's Checkout for a buyer through a member's link, and the ledger credits the sale to them", async () => {
      const offer = await onSale();
      const checkout = await buy(offer, graceCode);

      expect(checkout).toMatchObject({
        status: 'open',
        customerId: null,
        amountCents: 4_900,
        currency: 'usd',
        priceId: offer.stripePriceId,
        description: 'The editing course, from Night Market',
        successUrl: `${TEST_WEB_ORIGIN}/p/${pageToken}?bought=${offer.id}`,
        cancelUrl: `${TEST_WEB_ORIGIN}/p/${pageToken}`,
        expiresAt: new Date(clock.now().getTime() + HOUR),
        metadata: { troupe_project_id: project.id, troupe_offer_id: offer.id },
        paymentMetadata: paymentMetadata({
          projectId: project.id,
          kind: 'sale',
          sourceKey: salesKey,
          originId: offer.id,
          refCode: graceCode,
        }),
      });
      // Nothing keeps the buyer's Checkout: not the log either.
      const opened = logger.entries.find(({ message }) => message === 'sale checkout opened');
      expect(opened?.fields).toMatchObject({ offerId: offer.id, referred: true });
      expect(JSON.stringify(logger.entries)).not.toContain(checkout.url);

      const paymentIntentId = stripe.payCheckout(checkout.id);
      const outcome = await memory.ledger.recordPayment(paymentIntentId);
      expect(outcome).toMatchObject({
        kind: 'recorded',
        income: {
          projectId: project.id,
          kind: 'sale',
          sourceKey: salesKey,
          originId: offer.id,
          refCode: graceCode,
          amountCents: 4_900,
          currency: 'usd',
        },
      });
    });

    it('lands buyers on the thank-you link, and credits nobody for a link that is no member’s', async () => {
      const offer = await onSale({ ...COURSE, thankYouUrl: 'https://example.com/course/welcome' });
      const tag = (refCode: string | null) =>
        paymentMetadata({
          projectId: project.id,
          kind: 'sale',
          sourceKey: salesKey,
          originId: offer.id,
          refCode,
        });
      for (const ref of [undefined, null, '', 'not a code', 'ZZZZZZZZ', graceCode.slice(1)]) {
        const checkout = await buy(offer, ref);
        expect(checkout.successUrl).toBe('https://example.com/course/welcome');
        expect(checkout.paymentMetadata).toEqual(tag(null));
      }
      // A code as people type it, in lower case or with a dash, is still the member's.
      const typed = `${graceCode.slice(0, 4).toLowerCase()}-${graceCode.slice(4)}`;
      expect((await buy(offer, typed)).paymentMetadata).toEqual(tag(graceCode));
    });

    it('makes the product and price at once for a buyer who comes before the job', async () => {
      await complete();
      const offer = await draft();
      await memory.offers.activate(ada, project.id, offer.id, offer.version);

      const checkout = await buy(offer);
      const synced = await stored(offer);
      expect(checkout.priceId).toBe(synced.stripePriceId);
      expect(synced.syncedVersion).toBe(synced.version);

      stripe.calls.length = 0;
      expect(await memory.offerJobs.drain()).toMatchObject({ completed: 1 });
      expect(stripe.calls).toEqual([]);
    });

    it('sells only what is on sale on an open page', async () => {
      const offer = await onSale();
      const unpublished = await draft({ title: 'Presets', priceCents: 1_500 });
      const { project: other } = await memory.projects.create(ada, { title: 'Autumn' });
      const elsewhere = await memory.offers.create(ada, other.id, COURSE);
      for (const offerId of [unpublished.id, elsewhere.id, 'not-an-id']) {
        const refused = memory.offers.buy(pageToken, { offerId });
        await expect(refused).rejects.toBeInstanceOf(NotFound);
        await expect(refused).rejects.toMatchObject({ code: 'offer_not_found' });
      }
      await expect(
        memory.offers.buy('no-such-page-token-000000000000000', { offerId: offer.id }),
      ).rejects.toMatchObject({ code: 'page_not_found' });
      await memory.pages.close(ada, project.id);
      await expect(memory.offers.buy(pageToken, { offerId: offer.id })).rejects.toMatchObject({
        code: 'page_not_found',
      });
    });

    it('takes an archived offer off the page, while a Checkout opened before still pays', async () => {
      const offer = await onSale();
      const opened = await buy(offer);
      const archived = await memory.offers.archive(ada, project.id, offer.id, offer.version);
      expect(archived).toMatchObject({ status: 'archived', archivedAt: clock.now() });
      await expect(memory.offers.buy(pageToken, { offerId: offer.id })).rejects.toMatchObject({
        code: 'offer_not_found',
      });
      await expect(
        memory.offers.archive(ada, project.id, offer.id, archived.version),
      ).rejects.toMatchObject({ code: 'offer_archived' });

      const outcome = await memory.ledger.recordPayment(stripe.payCheckout(opened.id));
      expect(outcome).toMatchObject({ income: { kind: 'sale', originId: offer.id } });

      // On sale again, at the price Stripe has for it already.
      const again = await memory.offers.activate(ada, project.id, offer.id, archived.version);
      expect(again).toMatchObject({ status: 'active', archivedAt: null, currency: 'usd' });
      await memory.offerJobs.drain();
      expect(stripe.prices.size).toBe(1);
      expect((await buy(offer)).priceId).toBe(offer.stripePriceId);
    });

    it('shows the offers on sale on the page, and nothing of the drafts', async () => {
      const offer = await onSale();
      await draft({ title: 'Presets', priceCents: 1_500 });
      const page = await memory.publicPages.view(pageToken, {
        address: '203.0.113.7',
        userAgent: 'test',
        ref: null,
        userId: null,
      });
      expect(page.offers).toEqual([
        {
          id: offer.id,
          title: 'The editing course',
          description: 'Six lessons, one short film.',
          priceCents: 4_900,
          currency: 'usd',
          left: null,
        },
      ]);
    });
  });

  describe('limits and quantities (#147)', () => {
    /** Stripe's word on a buyer's Checkout, as its webhook brings it, through the handler. */
    async function settle(
      type: 'checkout.session.completed' | 'checkout.session.expired',
      checkout: { readonly id: string; readonly metadata: Readonly<Record<string, string>> },
      mode = 'payment',
    ): Promise<void> {
      const { payload } = checkoutEvent(type, checkout.id, { mode, metadata: checkout.metadata });
      const event: StoredStripeEvent = {
        id: `evt_test_${type}_${checkout.id}`,
        endpoint: 'platform',
        type,
        account: null,
        payload,
        createdAt: clock.now(),
        receivedAt: clock.now(),
        status: 'pending',
        attempts: 0,
        lastError: null,
        processedAt: null,
      };
      for (const handler of offerEventHandlers(memory.offers)) {
        if (handler.types.includes(type)) await handler.handle(event);
      }
    }

    async function read(offer: Offer) {
      return memory.offers.get(ada, project.id, offer.id);
    }

    it('sells several at once in one Checkout, and the sale is their price together', async () => {
      const offer = await onSale();
      const checkout = await buy(offer, null, 2);
      expect(checkout).toMatchObject({
        priceId: offer.stripePriceId,
        quantity: 2,
        amountCents: 9_800,
        metadata: { troupe_purchase_id: expect.any(String) as string },
      });
      const paymentIntentId = stripe.payCheckout(checkout.id);
      expect(await memory.ledger.recordPayment(paymentIntentId)).toMatchObject({
        income: { kind: 'sale', originId: offer.id, amountCents: 9_800 },
      });
      // One at a time when the buyer says nothing, and never more than ten.
      expect((await buy(offer)).quantity).toBe(1);
      for (const quantity of [0, 11, 1.5]) {
        await expect(
          memory.offers.buy(pageToken, { offerId: offer.id, quantity }),
        ).rejects.toMatchObject({ code: 'purchase_invalid' });
      }
    });

    it('holds what open Checkouts sell under the limit, and refuses more than are left', async () => {
      const offer = await onSale({ ...COURSE, limit: 3 });
      expect(await read(offer)).toMatchObject({ limit: 3, sold: 0, left: 3 });
      await buy(offer, null, 2);
      expect(await read(offer)).toMatchObject({ sold: 0, left: 1 });

      const opened = () => stripe.calls.filter((call) => call.startsWith('createPaymentCheckout'));
      const before = opened().length;
      await expect(
        memory.offers.buy(pageToken, { offerId: offer.id, quantity: 2 }),
      ).rejects.toMatchObject({ code: 'sold_out', details: { left: 1 } });
      await buy(offer, null, 1);
      await expect(memory.offers.buy(pageToken, { offerId: offer.id })).rejects.toMatchObject({
        code: 'sold_out',
        details: { left: 0 },
      });
      // A refusal asks nothing of Stripe.
      expect(opened().length).toBe(before + 1);

      const page = await memory.publicPages.view(pageToken, {
        address: '203.0.113.7',
        userAgent: 'test',
        ref: null,
        userId: null,
      });
      expect(page.offers).toMatchObject([{ id: offer.id, left: 0 }]);
    });

    it('counts a paid Checkout as sold, and gives back what an expired one held', async () => {
      const offer = await onSale({ ...COURSE, limit: 3 });
      const paying = await buy(offer, null, 2);
      const leaving = await buy(offer, null, 1);
      expect(await read(offer)).toMatchObject({ sold: 0, left: 0 });

      stripe.payCheckout(paying.id);
      await settle('checkout.session.completed', paying);
      await stripe.expireCheckoutSession(leaving.id);
      await settle('checkout.session.expired', leaving);
      expect(await read(offer)).toMatchObject({ sold: 2, left: 1 });
      expect(await memory.offers.list(ada, project.id)).toMatchObject([{ sold: 2, left: 1 }]);
      expect(logger.entries.filter(({ message }) => message === 'purchase settled')).toHaveLength(
        2,
      );

      // Stripe's word again changes nothing.
      await settle('checkout.session.completed', paying);
      await settle('checkout.session.expired', leaving);
      expect(await read(offer)).toMatchObject({ sold: 2, left: 1 });
    });

    it('holds an open Checkout until an hour after it expired, while Stripe says nothing', async () => {
      const offer = await onSale({ ...COURSE, limit: 1 });
      await buy(offer);
      clock.advance({ hours: 2, ms: -1 });
      await expect(memory.offers.buy(pageToken, { offerId: offer.id })).rejects.toMatchObject({
        code: 'sold_out',
      });
      clock.advance({ ms: 1 });
      expect(await read(offer)).toMatchObject({ sold: 0, left: 1 });
      await expect(buy(offer)).resolves.toMatchObject({ status: 'open' });
    });

    it('gives back at once what a Checkout Stripe never made held', async () => {
      const offer = await onSale({ ...COURSE, limit: 2 });
      stripe.failing = new Error('Stripe is down.');
      await expect(buy(offer, null, 2)).rejects.toThrow('Stripe is down.');
      stripe.failing = null;
      expect(await read(offer)).toMatchObject({ sold: 0, left: 2 });
      await expect(buy(offer, null, 2)).resolves.toMatchObject({ quantity: 2 });
    });

    it("settles only from a purchase's own Checkout, and leaves other Checkouts alone", async () => {
      const offer = await onSale({ ...COURSE, limit: 2 });
      const first = await buy(offer);
      const second = await buy(offer);
      stripe.payCheckout(second.id);
      // An event that names one purchase with another's Checkout settles nothing.
      await memory.offers.syncPurchase(first.metadata.troupe_purchase_id!, second.id);
      expect(await read(offer)).toMatchObject({ sold: 0, left: 0 });
      expect(logger.entries).toContainEqual(
        expect.objectContaining({
          level: 'warn',
          message: 'purchase not settled: the Checkout is not its own',
        }),
      );

      // Setup-mode Checkouts are pledges', and Checkouts with no purchase are someone else's.
      stripe.calls.length = 0;
      await settle('checkout.session.completed', { id: second.id, metadata: {} });
      await settle('checkout.session.completed', second, 'setup');
      expect(stripe.calls).toEqual([]);
      expect(await read(offer)).toMatchObject({ sold: 0 });
    });
  });

  describe('giving sales back when the project is cancelled (#144)', () => {
    const FEE = cardFee(COURSE.priceCents);

    /** A buyer pays for `offer`, and the ledger records it: its fee settled unless `feeCents` is null. */
    async function sale(offer: Offer, feeCents?: number | null): Promise<Income> {
      const checkout = await buy(offer);
      const paymentIntentId = stripe.payCheckout(
        checkout.id,
        feeCents === undefined ? {} : { feeCents },
      );
      await memory.ledger.recordPayment(paymentIntentId);
      return (await memory.incomeRepository.byPaymentIntent(paymentIntentId))!;
    }

    /** The team cancels the project, as a cancel request does (#99), queueing the refund. */
    async function cancel(): Promise<void> {
      const current = (await memory.projectRepository.get(project.id))!;
      await memory.unitOfWork.run(async () => {
        await memory.projectRepository.update({
          ...current,
          status: 'cancelled',
          cancelledAt: clock.now(),
        });
        await memory.offerJobs.enqueue(
          'sales.refund',
          { projectId: project.id },
          { key: `sales-refund:${project.id}` },
        );
      });
    }

    async function refunded(income: Income): Promise<number> {
      return (await stripe.retrieveCharge(income.chargeId))!.refundedCents;
    }

    it("gives every sale back, less Stripe's fee, and only once the project is cancelled", async () => {
      const offer = await onSale();
      const sales = [await sale(offer), await sale(offer)];
      await memory.offers.refundSales(project.id);
      expect(stripe.calls.filter((call) => call.startsWith('refundPayment'))).toEqual([]);

      await cancel();
      expect(await memory.offerJobs.drain()).toMatchObject({ completed: 1, failed: 0 });
      for (const income of sales) {
        expect(await refunded(income)).toBe(COURSE.priceCents - FEE);
      }
      expect(logger.entries).toContainEqual(
        expect.objectContaining({
          message: 'sales refunded',
          fields: expect.objectContaining({ refunded: 2, waiting: 0 }) as unknown,
        }),
      );

      // Given back once, however often it runs.
      await memory.offers.refundSales(project.id);
      for (const income of sales) {
        expect((await stripe.retrieveCharge(income.chargeId))!.refunds).toHaveLength(1);
      }
    });

    it("waits for the ledger to record a sale's fee, and gives the rest back meanwhile", async () => {
      const offer = await onSale();
      const settled = await sale(offer);
      const pending = await sale(offer, null);
      await cancel();
      await expect(memory.offers.refundSales(project.id)).rejects.toThrow(/wait for the ledger/);
      expect(await refunded(settled)).toBe(COURSE.priceCents - FEE);
      expect(await refunded(pending)).toBe(0);

      stripe.settle(pending.chargeId, FEE);
      await memory.ledger.syncCharge(pending.chargeId);
      await memory.offers.refundSales(project.id);
      expect(await refunded(pending)).toBe(COURSE.priceCents - FEE);
      expect((await stripe.retrieveCharge(settled.chargeId))!.refunds).toHaveLength(1);
    });

    it('leaves a disputed payment to the bank', async () => {
      const disputed = await sale(await onSale());
      stripe.dispute(disputed.chargeId);
      await memory.ledger.syncCharge(disputed.chargeId);
      await cancel();
      await memory.offers.refundSales(project.id);
      expect(await refunded(disputed)).toBe(0);
      expect(logger.entries).toContainEqual(
        expect.objectContaining({
          level: 'warn',
          message: 'sale not refunded: its payment is disputed',
        }),
      );
    });

    it('gives back a sale paid after the project was cancelled, through a Checkout opened before', async () => {
      const offer = await onSale();
      const checkout = await buy(offer);
      await cancel();
      await memory.offerJobs.drain();

      const paymentIntentId = stripe.payCheckout(checkout.id);
      await memory.ledger.recordPayment(paymentIntentId);
      expect(await memory.ledgerJobs.drain()).toMatchObject({ completed: 1, failed: 0 });
      const income = (await memory.incomeRepository.byPaymentIntent(paymentIntentId))!;
      expect(await refunded(income)).toBe(COURSE.priceCents - FEE);
    });
  });
});
