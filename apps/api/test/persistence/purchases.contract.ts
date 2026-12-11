import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Offer } from '../../src/domain/offers.js';
import { PURCHASE_HOLD_GRACE_MS, type Purchase } from '../../src/domain/purchases.js';
import type { OfferRepository } from '../../src/repositories/offers.js';
import type { ProjectRepository } from '../../src/repositories/projects.js';
import type { PurchaseRepository } from '../../src/repositories/purchases.js';
import { type UnitOfWork, UnitOfWorkRequiredError } from '../../src/repositories/unit-of-work.js';
import type { UserRepository } from '../../src/repositories/users.js';

export interface PurchaseHarness {
  readonly purchases: PurchaseRepository;
  readonly unitOfWork: UnitOfWork;
  /** For the projects and offers purchases are of, and the people who write them. */
  readonly offers: OfferRepository;
  readonly projects: ProjectRepository;
  readonly users: UserRepository;
}

/** Ids that sort as their numbers do. */
function id(n: number): string {
  return `00000000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
}

/** The contract every store of purchases (#147) passes, each test on an empty one. */
export function purchaseContract(name: string, create: () => Promise<PurchaseHarness>): void {
  describe(`purchase repository contract (${name})`, () => {
    let harness: PurchaseHarness;
    let owner: string;
    let projectId: string;
    let offerId: string;
    const at = new Date('2026-12-10T10:00:00.000Z');
    const minutes = (n: number) => new Date(at.getTime() + n * 60_000);
    let sequence = 0x300;
    const nextId = () => id((sequence += 1));

    const run = <T>(work: () => Promise<T>) => harness.unitOfWork.run(work);

    async function project(): Promise<string> {
      const created = nextId();
      await run(() =>
        harness.projects.insert({
          id: created,
          title: 'Six Kitchens, One Night',
          description: 'A dinner cooked by six chefs.',
          pitchVideoUrl: null,
          plan: null,
          pageStatus: 'draft',
          pageToken: null,
          pageOpenedAt: null,
          pageClosedAt: null,
          timezone: 'UTC',
          status: 'active',
          activatedAt: at,
          completedAt: null,
          cancelledAt: null,
          createdBy: owner,
          createdAt: at,
          updatedAt: at,
          version: 1,
        }),
      );
      return created;
    }

    async function offer(inProject: string): Promise<string> {
      const created: Offer = {
        id: nextId(),
        projectId: inProject,
        status: 'active',
        title: 'A seat at the table',
        description: null,
        priceCents: 4_900,
        thankYouUrl: null,
        sourceKey: '00000000-0000-7000-8000-0000000000b2',
        limit: 40,
        currency: 'cad',
        activatedAt: at,
        archivedAt: null,
        stripeProductId: null,
        stripePriceId: null,
        stripePriceCents: null,
        syncedVersion: null,
        version: 2,
        createdBy: owner,
        createdAt: at,
        updatedAt: at,
      };
      await run(() => harness.offers.insert(created));
      return created.id;
    }

    /** An open purchase of `quantity`, whose Checkout expires at `expiresAt`. */
    function opened(changes: Partial<Purchase> = {}): Purchase {
      return {
        id: nextId(),
        projectId,
        offerId,
        quantity: 2,
        status: 'open',
        checkoutSessionId: null,
        expiresAt: minutes(60),
        paidAt: null,
        createdAt: at,
        updatedAt: at,
        ...changes,
      };
    }

    function paid(purchase: Purchase, n = 10): Purchase {
      return {
        ...purchase,
        status: 'paid',
        checkoutSessionId: purchase.checkoutSessionId ?? `cs_test_${purchase.id.slice(-4)}`,
        paidAt: minutes(n),
        updatedAt: minutes(n),
      };
    }

    async function insert(...purchases: Purchase[]): Promise<void> {
      for (const purchase of purchases) await run(() => harness.purchases.insert(purchase));
    }

    beforeEach(async () => {
      harness = await create();
      owner = randomUUID();
      await harness.users.provision({
        id: owner,
        clerkUserId: `user_${owner}`,
        email: null,
        emailVerified: false,
        displayName: 'Maya',
        avatarUrl: null,
        timezone: 'UTC',
        clerkUpdatedAt: null,
        createdAt: at,
      });
      projectId = await project();
      offerId = await offer(projectId);
    });

    it('keeps a purchase and reads it back by id, locked in a unit too', async () => {
      const purchase = opened();
      await insert(purchase);
      expect(await harness.purchases.get(purchase.id)).toEqual(purchase);
      expect(await run(() => harness.purchases.get(purchase.id, { forUpdate: true }))).toEqual(
        purchase,
      );
      expect(await harness.purchases.get(nextId())).toBeNull();
    });

    it('changes purchases only in a unit of work', async () => {
      const purchase = opened();
      await expect(harness.purchases.insert(purchase)).rejects.toBeInstanceOf(
        UnitOfWorkRequiredError,
      );
      await insert(purchase);
      await expect(harness.purchases.update(paid(purchase))).rejects.toBeInstanceOf(
        UnitOfWorkRequiredError,
      );
      expect(await harness.purchases.get(purchase.id)).toEqual(purchase);
    });

    it('saves its Checkout, status and times, and never what or how many it bought', async () => {
      const purchase = opened();
      await insert(purchase);
      const made: Purchase = {
        ...purchase,
        checkoutSessionId: 'cs_test_a1',
        expiresAt: minutes(59),
        updatedAt: minutes(1),
      };
      await run(() => harness.purchases.update(made));
      expect(await harness.purchases.get(purchase.id)).toEqual(made);

      await run(() => harness.purchases.update({ ...paid(made), quantity: 9 }));
      expect(await harness.purchases.get(purchase.id)).toEqual(paid(made));
      await expect(run(() => harness.purchases.update(opened()))).rejects.toThrow();
    });

    it("tallies what each of a project's offers sold, and what open Checkouts hold", async () => {
      const other = await offer(projectId);
      const graceEnds = (purchase: Purchase) =>
        new Date(purchase.expiresAt.getTime() + PURCHASE_HOLD_GRACE_MS);
      const holding = opened({ quantity: 3 });
      const soldOnce = paid(opened({ quantity: 2 }));
      const soldTwice = paid(opened({ quantity: 1, expiresAt: minutes(5) }));
      const expired = opened({ status: 'expired', quantity: 4, updatedAt: minutes(61) });
      const otherHolding = opened({ offerId: other, quantity: 1 });
      // Another project's purchases are its own.
      const elsewhereProject = await project();
      const elsewhere = paid(
        opened({ projectId: elsewhereProject, offerId: await offer(elsewhereProject) }),
      );
      await insert(holding, soldOnce, soldTwice, expired, otherHolding, elsewhere);

      expect(await harness.purchases.tally(projectId, minutes(30))).toEqual(
        new Map([
          [offerId, { sold: 3, held: 3 }],
          [other, { sold: 0, held: 1 }],
        ]),
      );
      // An open Checkout holds until a while after it expires; what sold stays sold.
      const lastHeld = new Date(graceEnds(holding).getTime() - 1);
      expect((await harness.purchases.tally(projectId, lastHeld)).get(offerId)).toEqual({
        sold: 3,
        held: 3,
      });
      expect(await harness.purchases.tally(projectId, graceEnds(holding))).toEqual(
        new Map([[offerId, { sold: 3, held: 0 }]]),
      );
      expect(await harness.purchases.tally(nextId(), at)).toEqual(new Map());
    });
  });
}
