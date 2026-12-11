import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Offer } from '../../src/domain/offers.js';
import type { OfferRepository } from '../../src/repositories/offers.js';
import type { ProjectRepository } from '../../src/repositories/projects.js';
import { type UnitOfWork, UnitOfWorkRequiredError } from '../../src/repositories/unit-of-work.js';
import type { UserRepository } from '../../src/repositories/users.js';

export interface OfferHarness {
  readonly offers: OfferRepository;
  readonly unitOfWork: UnitOfWork;
  /** For the projects offers belong to, and the people who write them. */
  readonly projects: ProjectRepository;
  readonly users: UserRepository;
}

/** Ids that sort as their numbers do. */
function id(n: number): string {
  return `00000000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
}

/** The contract every store of offers (#38) passes, each test on an empty one. */
export function offerContract(name: string, create: () => Promise<OfferHarness>): void {
  describe(`offer repository contract (${name})`, () => {
    let harness: OfferHarness;
    let owner: string;
    let projectId: string;
    const at = new Date('2026-12-10T10:00:00.000Z');
    const minutes = (n: number) => new Date(at.getTime() + n * 60_000);
    let sequence = 0x200;
    const nextId = () => id((sequence += 1));

    const run = <T>(work: () => Promise<T>) => harness.unitOfWork.run(work);

    async function project(): Promise<string> {
      const created = nextId();
      await run(() =>
        harness.projects.insert({
          id: created,
          title: 'Night Market',
          description: 'A short film.',
          pitchVideoUrl: null,
          plan: null,
          pageStatus: 'draft',
          pageToken: null,
          pageOpenedAt: null,
          pageClosedAt: null,
          timezone: 'UTC',
          status: 'done',
          activatedAt: at,
          completedAt: at,
          cancelledAt: null,
          createdBy: owner,
          createdAt: at,
          updatedAt: at,
          version: 1,
        }),
      );
      return created;
    }

    function draft(changes: Partial<Offer> = {}): Offer {
      return {
        id: nextId(),
        projectId,
        status: 'draft',
        title: 'The editing course',
        description: 'Six lessons, one project.',
        priceCents: 4_900,
        thankYouUrl: 'https://example.com/course/welcome',
        sourceKey: null,
        limit: null,
        currency: null,
        activatedAt: null,
        archivedAt: null,
        stripeProductId: null,
        stripePriceId: null,
        stripePriceCents: null,
        syncedVersion: null,
        version: 1,
        createdBy: owner,
        createdAt: at,
        updatedAt: at,
        ...changes,
      };
    }

    /** The offer, on sale under a source of the terms, one version on. */
    function onSale(offer: Offer, n = 1): Offer {
      return {
        ...offer,
        status: 'active',
        sourceKey: '00000000-0000-7000-8000-0000000000b2',
        currency: 'usd',
        activatedAt: minutes(n),
        version: offer.version + 1,
        updatedAt: minutes(n),
      };
    }

    /** What Stripe has for the offer at its version. */
    function synced(offer: Offer, priceId = 'price_test_1'): Offer {
      return {
        ...offer,
        stripeProductId: `troupe_offer_${offer.id}`,
        stripePriceId: priceId,
        stripePriceCents: offer.priceCents,
        syncedVersion: offer.version,
      };
    }

    beforeEach(async () => {
      harness = await create();
      owner = randomUUID();
      await harness.users.provision({
        id: owner,
        clerkUserId: `user_${owner}`,
        email: null,
        emailVerified: false,
        displayName: 'Ada',
        avatarUrl: null,
        timezone: 'UTC',
        clerkUpdatedAt: null,
        createdAt: at,
      });
      projectId = await project();
    });

    it('keeps an offer and reads it back by id, locked in a unit too', async () => {
      const offer = draft();
      await run(() => harness.offers.insert(offer));
      expect(await harness.offers.get(offer.id)).toEqual(offer);
      expect(await run(() => harness.offers.get(offer.id, { forUpdate: true }))).toEqual(offer);
      expect(await harness.offers.get(nextId())).toBeNull();

      const bare = draft({ description: null, thankYouUrl: null });
      await run(() => harness.offers.insert(bare));
      expect(await harness.offers.get(bare.id)).toEqual(bare);

      const seats = draft({ limit: 40 });
      await run(() => harness.offers.insert(seats));
      expect(await harness.offers.get(seats.id)).toEqual(seats);
      expect((await harness.offers.list(projectId)).map(({ limit }) => limit)).toEqual([
        null,
        null,
        40,
      ]);
    });

    it("lists a project's offers oldest first, archived ones included, and no one else's", async () => {
      const later = draft({ createdAt: minutes(2), updatedAt: minutes(2) });
      const first = draft({ createdAt: minutes(1), updatedAt: minutes(1) });
      // Written at the same moment as `later`, with a later id: it comes after.
      const sameMoment = draft({ createdAt: minutes(2), updatedAt: minutes(2) });
      const archived = draft({
        status: 'archived',
        archivedAt: minutes(3),
        createdAt: minutes(3),
        updatedAt: minutes(3),
      });
      const elsewhere = draft({ projectId: await project() });
      for (const offer of [sameMoment, later, archived, elsewhere, first]) {
        await run(() => harness.offers.insert(offer));
      }
      expect((await harness.offers.list(projectId)).map(({ id: offerId }) => offerId)).toEqual([
        first.id,
        later.id,
        sameMoment.id,
        archived.id,
      ]);
      expect(await harness.offers.list(nextId())).toEqual([]);
    });

    it('changes offers only in a unit of work', async () => {
      const offer = draft();
      await expect(harness.offers.insert(offer)).rejects.toBeInstanceOf(UnitOfWorkRequiredError);
      await run(() => harness.offers.insert(offer));
      await expect(harness.offers.update(onSale(offer))).rejects.toBeInstanceOf(
        UnitOfWorkRequiredError,
      );
      await expect(harness.offers.recordSync(synced(onSale(offer)))).rejects.toBeInstanceOf(
        UnitOfWorkRequiredError,
      );
      expect(await harness.offers.get(offer.id)).toEqual(offer);
    });

    it("saves an offer's fields, and leaves what Stripe has to recordSync", async () => {
      const offer = draft();
      await run(() => harness.offers.insert(offer));
      const active = onSale(offer);
      await run(() => harness.offers.update(active));
      expect(await harness.offers.get(offer.id)).toEqual(active);

      expect(await run(() => harness.offers.recordSync(synced(active)))).toBe(true);
      const changed: Offer = {
        ...active,
        title: 'The full course',
        description: null,
        priceCents: 5_900,
        thankYouUrl: null,
        limit: 120,
        version: active.version + 1,
        updatedAt: minutes(2),
      };
      // Whatever Stripe fields an update carries, the stored ones stay.
      await run(() =>
        harness.offers.update({ ...changed, stripePriceId: null, syncedVersion: null }),
      );
      expect(await harness.offers.get(offer.id)).toEqual({
        ...changed,
        stripeProductId: `troupe_offer_${offer.id}`,
        stripePriceId: 'price_test_1',
        stripePriceCents: 4_900,
        syncedVersion: active.version,
      });

      const archived: Offer = {
        ...changed,
        status: 'archived',
        archivedAt: minutes(3),
        version: changed.version + 1,
        updatedAt: minutes(3),
      };
      await run(() => harness.offers.update(archived));
      expect(await harness.offers.get(offer.id)).toMatchObject({
        status: 'archived',
        archivedAt: minutes(3),
        activatedAt: minutes(1),
        currency: 'usd',
      });
      await expect(run(() => harness.offers.update(draft()))).rejects.toThrow();
    });

    it('keeps what Stripe has only while the offer is still at the version it was made for', async () => {
      const offer = draft();
      await run(() => harness.offers.insert(offer));
      const active = onSale(offer);
      await run(() => harness.offers.update(active));

      // The owner changed the price while Stripe was being asked: the answer is for the old one.
      const repriced: Offer = {
        ...active,
        priceCents: 5_900,
        version: active.version + 1,
        updatedAt: minutes(2),
      };
      await run(() => harness.offers.update(repriced));
      expect(await run(() => harness.offers.recordSync(synced(active)))).toBe(false);
      expect(await harness.offers.get(offer.id)).toEqual(repriced);

      // Asked again for the new price, it keeps it, leaving the offer's own fields as they are.
      const current = synced(repriced, 'price_test_2');
      expect(
        await run(() => harness.offers.recordSync({ ...current, title: 'Not saved this way' })),
      ).toBe(true);
      expect(await harness.offers.get(offer.id)).toEqual(current);
      expect(await run(() => harness.offers.recordSync(synced(draft())))).toBe(false);
    });
  });
}
