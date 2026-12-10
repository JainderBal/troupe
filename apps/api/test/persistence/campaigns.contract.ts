import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Campaign, Pledge, Reward } from '../../src/domain/campaigns.js';
import type { Income } from '../../src/domain/ledger.js';
import type { CampaignRepository } from '../../src/repositories/campaigns.js';
import type { IncomeRepository } from '../../src/repositories/ledger.js';
import type { PledgeRepository } from '../../src/repositories/pledges.js';
import type { ProjectRepository } from '../../src/repositories/projects.js';
import { UnitOfWorkRequiredError, type UnitOfWork } from '../../src/repositories/unit-of-work.js';
import type { UserRepository } from '../../src/repositories/users.js';

export interface CampaignHarness {
  readonly campaigns: CampaignRepository;
  readonly pledges: PledgeRepository;
  readonly unitOfWork: UnitOfWork;
  /** For the payments of paid pledges, which refunds owed read (#99). */
  readonly income: IncomeRepository;
  /** For the projects campaigns belong to, and the people who make them. */
  readonly projects: ProjectRepository;
  readonly users: UserRepository;
}

/** Ids that sort as their numbers do. */
function id(n: number): string {
  return `00000000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
}

/** The contract every store of campaigns and pledges (#97) passes, each test on an empty one. */
export function campaignContract(name: string, create: () => Promise<CampaignHarness>): void {
  describe(`campaign and pledge repository contract (${name})`, () => {
    let harness: CampaignHarness;
    let owner: string;
    const at = new Date('2026-12-10T10:00:00.000Z');
    const minutes = (n: number) => new Date(at.getTime() + n * 60_000);
    const deadline = new Date('2027-01-09T18:00:00.000Z');
    let sequence = 0x100;
    const nextId = () => id((sequence += 1));
    let pledgeCount = 0;

    const run = <T>(work: () => Promise<T>) => harness.unitOfWork.run(work);

    async function person(): Promise<string> {
      const userId = randomUUID();
      await harness.users.provision({
        id: userId,
        clerkUserId: `user_${userId}`,
        email: null,
        emailVerified: false,
        displayName: 'Creator',
        avatarUrl: null,
        timezone: 'UTC',
        clerkUpdatedAt: null,
        createdAt: at,
      });
      return userId;
    }

    async function project(status: 'active' | 'done' = 'active'): Promise<string> {
      const projectId = nextId();
      await run(() =>
        harness.projects.insert({
          id: projectId,
          title: 'Night Market',
          description: 'A short film.',
          pitchVideoUrl: null,
          plan: null,
          pageStatus: 'draft',
          pageToken: null,
          pageOpenedAt: null,
          pageClosedAt: null,
          timezone: 'UTC',
          status,
          activatedAt: at,
          completedAt: status === 'done' ? at : null,
          cancelledAt: null,
          createdBy: owner,
          createdAt: at,
          updatedAt: at,
          version: 1,
        }),
      );
      return projectId;
    }

    function reward(n: number, changes: Partial<Reward> = {}): Reward {
      return {
        id: nextId(),
        title: `Reward ${String(n)}`,
        description: null,
        minimumCents: 2_500,
        limit: null,
        ...changes,
      };
    }

    function draft(projectId: string, rewards: readonly Reward[] = []): Campaign {
      return {
        id: nextId(),
        projectId,
        status: 'draft',
        goalCents: 500_000,
        deadline,
        sourceKey: null,
        currency: null,
        launchedAt: null,
        launchedBy: null,
        collectUntil: null,
        endedAt: null,
        endedBy: null,
        settledAt: null,
        rewards,
        version: 1,
        createdBy: owner,
        createdAt: at,
        updatedAt: at,
      };
    }

    function live(campaign: Campaign): Campaign {
      return {
        ...campaign,
        status: 'live',
        sourceKey: 'backing',
        currency: 'usd',
        launchedAt: minutes(5),
        launchedBy: owner,
        version: campaign.version + 1,
        updatedAt: minutes(5),
      };
    }

    /** A live campaign of a new project, with these rewards. */
    async function launched(
      rewards: readonly Reward[] = [],
      projectId?: string,
    ): Promise<Campaign> {
      const made = draft(projectId ?? (await project()), rewards);
      await run(() => harness.campaigns.insert(made));
      await run(() => harness.campaigns.update(live(made)));
      return live(made);
    }

    /** A new pledge, its Checkout still open for an hour. */
    function pledge(campaign: Campaign, changes: Partial<Pledge> = {}): Pledge {
      pledgeCount += 1;
      const n = String(pledgeCount);
      return {
        id: nextId(),
        campaignId: campaign.id,
        rewardId: null,
        amountCents: 2_500,
        email: `backer${n}@example.com`,
        refCode: null,
        status: 'pending',
        stripeCustomerId: `cus_test${n}`,
        checkoutSessionId: `cs_test${n}`,
        checkoutExpiresAt: minutes(60),
        setupIntentId: null,
        paymentMethodId: null,
        linkTokenHash: null,
        createdAt: at,
        updatedAt: at,
        activatedAt: null,
        cancelledAt: null,
        paymentIntentId: null,
        paidAt: null,
        chargeFailure: null,
        payCheckoutSessionId: null,
        payCheckoutExpiresAt: null,
        payAttempts: 0,
        refundId: null,
        refundedCents: null,
        endedAt: null,
        ...changes,
      };
    }

    /** The pledge once Stripe saved its card: active, with its own link. */
    function saved(kept: Pledge): Pledge {
      const n = kept.checkoutSessionId.slice('cs_test'.length);
      return {
        ...kept,
        status: 'active',
        setupIntentId: `seti_test${n}`,
        paymentMethodId: `pm_test${n}`,
        linkTokenHash: Number(n).toString(16).padStart(64, '0'),
        activatedAt: minutes(10),
        updatedAt: minutes(10),
      };
    }

    function cancelled(kept: Pledge): Pledge {
      return { ...kept, status: 'cancelled', cancelledAt: minutes(20), updatedAt: minutes(20) };
    }

    /** An active pledge its campaign let go of (#98), never charged. */
    function released(kept: Pledge): Pledge {
      return { ...kept, status: 'released', endedAt: minutes(30), updatedAt: minutes(30) };
    }

    /** An active pledge charged at the deadline (#98), its payment kept before it is confirmed. */
    function charging(kept: Pledge, updatedAt = minutes(30)): Pledge {
      const n = kept.checkoutSessionId.slice('cs_test'.length);
      return { ...kept, status: 'charging', paymentIntentId: `pi_test${n}`, updatedAt };
    }

    function paid(kept: Pledge, updatedAt = minutes(31)): Pledge {
      return { ...charging(kept), status: 'paid', paidAt: updatedAt, updatedAt };
    }

    function failed(kept: Pledge, updatedAt = minutes(31)): Pledge {
      return {
        ...charging(kept),
        status: 'payment_failed',
        chargeFailure: 'card_declined',
        updatedAt,
      };
    }

    function dropped(kept: Pledge): Pledge {
      return { ...failed(kept), status: 'dropped', endedAt: minutes(40), updatedAt: minutes(40) };
    }

    function refunded(kept: Pledge): Pledge {
      const n = kept.checkoutSessionId.slice('cs_test'.length);
      return {
        ...paid(kept),
        status: 'refunded',
        refundId: `re_test${n}`,
        refundedCents: kept.amountCents - 100,
        endedAt: minutes(40),
        updatedAt: minutes(40),
      };
    }

    const DAY = 24 * 60 * 60_000;
    const collectUntil = new Date(deadline.getTime() + 7 * DAY);

    /** Saves a campaign as it moved on (#98). */
    async function moved(campaign: Campaign, changes: Partial<Campaign>): Promise<Campaign> {
      const next = {
        ...campaign,
        ...changes,
        version: campaign.version + 1,
        updatedAt: minutes(60),
      };
      await run(() => harness.campaigns.update(next));
      return next;
    }

    /** A campaign past its deadline (#98): collecting its pledges, funded or failed. */
    async function ended(
      status: 'collecting' | 'funded' | 'failed',
      changes: Partial<Campaign> = {},
    ): Promise<Campaign> {
      return moved(await launched(), {
        status,
        collectUntil,
        endedAt: status === 'collecting' ? null : deadline,
        ...changes,
      });
    }

    async function keep(...kept: Pledge[]): Promise<void> {
      await run(async () => {
        for (const one of kept) await harness.pledges.insert(one);
      });
    }

    /** The ledger's record of a paid pledge's payment: Stripe kept $1.03 of $25.00. */
    async function recorded(campaign: Campaign, kept: Pledge, changes: Partial<Income> = {}) {
      const n = kept.checkoutSessionId.slice('cs_test'.length);
      await run(() =>
        harness.income.insert({
          id: nextId(),
          projectId: campaign.projectId,
          kind: 'pledge',
          sourceKey: 'backing',
          originId: kept.id,
          refCode: null,
          paymentIntentId: kept.paymentIntentId!,
          chargeId: `ch_test${n}`,
          amountCents: kept.amountCents,
          currency: 'usd',
          settlement: {
            balanceTransactionId: `txn_test${n}`,
            grossCents: kept.amountCents,
            feeCents: 103,
            netCents: kept.amountCents - 103,
            currency: 'usd',
          },
          refundedCents: 0,
          disputeStatus: null,
          status: 'recorded',
          agreementVersion: 1,
          payerEmail: null,
          payerCountry: null,
          paidAt: minutes(31),
          recordedAt: minutes(32),
          updatedAt: minutes(32),
          ...changes,
        }),
      );
    }

    beforeEach(async () => {
      harness = await create();
      owner = await person();
    });

    it('keeps a draft with its rewards in order, and reads it back by project and by id', async () => {
      const film = await project();
      const kept = draft(film, [reward(1), reward(2, { description: 'Signed.', limit: 50 })]);

      await run(() => harness.campaigns.insert(kept));

      expect(await harness.campaigns.byProject(film)).toEqual(kept);
      expect(await run(() => harness.campaigns.byProject(film, { forUpdate: true }))).toEqual(kept);
      expect(await harness.campaigns.get(kept.id)).toEqual(kept);
      expect(await harness.campaigns.byProject(await project())).toBeNull();
      expect(await harness.campaigns.get(nextId())).toBeNull();
    });

    it('keeps one campaign per project', async () => {
      const film = await project();
      const first = draft(film);
      await run(() => harness.campaigns.insert(first));

      await expect(run(() => harness.campaigns.insert(draft(film)))).rejects.toThrow();
      expect((await harness.campaigns.byProject(film))?.id).toBe(first.id);
    });

    it("saves a campaign's fields and keeps its rewards, which a draft replaces in a new order", async () => {
      const film = await project();
      const [first, second] = [reward(1), reward(2)];
      const kept = draft(film, [first, second]);
      await run(() => harness.campaigns.insert(kept));

      const changed: Campaign = {
        ...kept,
        goalCents: 750_000,
        deadline: new Date('2027-01-20T18:00:00.000Z'),
        version: 2,
        updatedAt: minutes(1),
        rewards: [],
      };
      await run(() => harness.campaigns.update(changed));
      expect(await harness.campaigns.byProject(film)).toEqual({
        ...changed,
        rewards: [first, second],
      });

      // The first one gone, the second renamed and first, then a new one.
      const renamed = { ...second, title: 'Renamed', description: 'Now signed.' };
      const third = reward(3, { minimumCents: 10_000, limit: 10 });
      await run(() => harness.campaigns.replaceRewards(kept.id, [renamed, third]));
      expect((await harness.campaigns.get(kept.id))?.rewards).toEqual([renamed, third]);

      const launchedOne = live({ ...changed, rewards: [renamed, third] });
      await run(() => harness.campaigns.update(launchedOne));
      expect(await harness.campaigns.get(kept.id)).toEqual(launchedOne);

      await expect(run(() => harness.campaigns.update(draft(film)))).rejects.toThrow();
    });

    it('changes campaigns and pledges only in a unit of work', async () => {
      const kept = draft(await project());
      await expect(harness.campaigns.insert(kept)).rejects.toBeInstanceOf(UnitOfWorkRequiredError);
      await run(() => harness.campaigns.insert(kept));
      await expect(harness.campaigns.update(kept)).rejects.toBeInstanceOf(UnitOfWorkRequiredError);
      await expect(harness.campaigns.replaceRewards(kept.id, [])).rejects.toBeInstanceOf(
        UnitOfWorkRequiredError,
      );

      const pending = pledge(kept);
      await expect(harness.pledges.insert(pending)).rejects.toBeInstanceOf(UnitOfWorkRequiredError);
      await keep(pending);
      await expect(harness.pledges.update(saved(pending))).rejects.toBeInstanceOf(
        UnitOfWorkRequiredError,
      );
    });

    it('keeps a pledge as it goes, and finds it by id, by its Checkout and by its link', async () => {
      const campaign = await launched([reward(1)]);
      const pending = pledge(campaign, { rewardId: campaign.rewards[0]!.id, refCode: 'ADA22222' });
      await keep(pending);

      expect(await harness.pledges.get(pending.id)).toEqual(pending);
      expect(await harness.pledges.byCheckoutSession(pending.checkoutSessionId)).toEqual(pending);
      expect(
        await run(() =>
          harness.pledges.byCheckoutSession(pending.checkoutSessionId, { forUpdate: true }),
        ),
      ).toEqual(pending);

      const active = saved(pending);
      await run(() => harness.pledges.update(active));
      expect(await harness.pledges.byLinkHash(active.linkTokenHash!)).toEqual(active);
      expect(
        await run(() => harness.pledges.byLinkHash(active.linkTokenHash!, { forUpdate: true })),
      ).toEqual(active);

      await run(() => harness.pledges.update(cancelled(active)));
      expect(await harness.pledges.get(pending.id)).toEqual(cancelled(active));

      expect(await harness.pledges.get(nextId())).toBeNull();
      expect(await harness.pledges.byCheckoutSession('cs_test_none')).toBeNull();
      expect(await harness.pledges.byLinkHash('f'.repeat(64))).toBeNull();
      await expect(run(() => harness.pledges.update(pledge(campaign)))).rejects.toThrow();
    });

    it('keeps one pledge per Checkout, and per link', async () => {
      const campaign = await launched();
      const first = saved(pledge(campaign));
      await keep(first);

      await expect(
        keep(pledge(campaign, { checkoutSessionId: first.checkoutSessionId })),
      ).rejects.toThrow();
      await expect(
        keep({ ...saved(pledge(campaign)), linkTokenHash: first.linkTokenHash }),
      ).rejects.toThrow();
    });

    it("adds up a campaign's standing pledges: in all, per reward and per ref code", async () => {
      const campaign = await launched([reward(1), reward(2)]);
      const [signed, credit] = campaign.rewards as [Reward, Reward];
      const other = await launched();
      await keep(
        saved(pledge(campaign, { rewardId: signed.id, refCode: 'ADA22222', amountCents: 5_000 })),
        saved(pledge(campaign, { rewardId: signed.id, refCode: 'GRACE234', amountCents: 2_500 })),
        saved(pledge(campaign, { refCode: 'ADA22222', amountCents: 1_000 })),
        saved(pledge(campaign, { rewardId: credit.id, amountCents: 3_000 })),
        // Charged at the deadline, they stand until they're given up on (#98).
        charging(saved(pledge(campaign, { refCode: 'GRACE234', amountCents: 400 }))),
        paid(saved(pledge(campaign, { rewardId: credit.id, amountCents: 600 }))),
        paid(saved(pledge(campaign, { refCode: 'ADA22222', amountCents: 700 }))),
        failed(saved(pledge(campaign, { rewardId: credit.id, amountCents: 800 }))),
        // Pending, expired, cancelled, released, dropped and refunded pledges count for nothing,
        // nor do another campaign's.
        pledge(campaign, { rewardId: signed.id, refCode: 'ADA22222', amountCents: 9_000 }),
        pledge(campaign, { status: 'expired', amountCents: 9_000 }),
        cancelled(saved(pledge(campaign, { refCode: 'ADA22222', amountCents: 9_000 }))),
        released(saved(pledge(campaign, { refCode: 'ADA22222', amountCents: 9_000 }))),
        dropped(saved(pledge(campaign, { rewardId: credit.id, amountCents: 9_000 }))),
        refunded(saved(pledge(campaign, { refCode: 'GRACE234', amountCents: 9_000 }))),
        saved(pledge(other, { refCode: 'ADA22222', amountCents: 9_000 })),
      );

      expect(await harness.pledges.totals(campaign.id)).toEqual({
        backers: 8,
        pledgedCents: 14_000,
        byReward: new Map([
          [signed.id, { backers: 2, pledgedCents: 7_500 }],
          [credit.id, { backers: 3, pledgedCents: 4_400 }],
        ]),
        byRef: new Map([
          ['ADA22222', { backers: 3, pledgedCents: 6_700 }],
          ['GRACE234', { backers: 2, pledgedCents: 2_900 }],
          [null, { backers: 3, pledgedCents: 4_400 }],
        ]),
        collected: { backers: 2, pledgedCents: 1_300 },
      });
      expect(await harness.pledges.totals((await launched()).id)).toEqual({
        backers: 0,
        pledgedCents: 0,
        byReward: new Map(),
        byRef: new Map(),
        collected: { backers: 0, pledgedCents: 0 },
      });
    });

    it('counts the pledges holding each reward: active ones, and pending ones until an hour after their Checkout ends', async () => {
      const campaign = await launched([reward(1, { limit: 5 }), reward(2)]);
      const [signed, credit] = campaign.rewards as [Reward, Reward];
      await keep(
        saved(pledge(campaign, { rewardId: signed.id })),
        // Its Checkout ends in an hour, and it holds the reward an hour more.
        pledge(campaign, { rewardId: signed.id }),
        pledge(campaign, { rewardId: credit.id, checkoutExpiresAt: minutes(-60) }),
        pledge(campaign, { rewardId: signed.id, status: 'expired' }),
        cancelled(saved(pledge(campaign, { rewardId: credit.id }))),
        pledge(campaign),
        // Charged ones hold theirs (#98); released, dropped and refunded ones let it go.
        paid(saved(pledge(campaign, { rewardId: credit.id }))),
        released(saved(pledge(campaign, { rewardId: signed.id }))),
        dropped(saved(pledge(campaign, { rewardId: signed.id }))),
        refunded(saved(pledge(campaign, { rewardId: credit.id }))),
      );

      expect(await harness.pledges.held(campaign.id, at)).toEqual(
        new Map([
          [signed.id, 2],
          [credit.id, 1],
        ]),
      );
      expect(await harness.pledges.held(campaign.id, minutes(119))).toEqual(
        new Map([
          [signed.id, 2],
          [credit.id, 1],
        ]),
      );
      expect(await harness.pledges.held(campaign.id, minutes(120))).toEqual(
        new Map([
          [signed.id, 1],
          [credit.id, 1],
        ]),
      );
      expect(await harness.pledges.held((await launched()).id, at)).toEqual(new Map());
    });

    it("counts the standing pledges a ref code brought to the project's campaign", async () => {
      const campaign = await launched();
      const other = await launched();
      await keep(
        saved(pledge(campaign, { refCode: 'ADA22222' })),
        paid(saved(pledge(campaign, { refCode: 'ADA22222' }))),
        pledge(campaign, { refCode: 'ADA22222' }),
        cancelled(saved(pledge(campaign, { refCode: 'ADA22222' }))),
        released(saved(pledge(campaign, { refCode: 'ADA22222' }))),
        saved(pledge(campaign, { refCode: 'GRACE234' })),
        saved(pledge(other, { refCode: 'ADA22222' })),
      );

      expect(await harness.pledges.countReferred(campaign.projectId, 'ADA22222')).toBe(2);
      expect(await harness.pledges.countReferred(campaign.projectId, 'GRACE234')).toBe(1);
      expect(await harness.pledges.countReferred(campaign.projectId, 'BABBAGE2')).toBe(0);
      expect(await harness.pledges.countReferred(await project(), 'ADA22222')).toBe(0);
    });

    it('finds the live campaigns whose deadline came, the earliest first', async () => {
      const first = await launched();
      const later = await moved(await launched(), {
        deadline: new Date(deadline.getTime() + DAY),
      });
      await moved(await launched(), { status: 'cancelled', endedAt: at, endedBy: owner });
      const drafted = await project();
      await run(() =>
        harness.campaigns.insert({
          ...draft(drafted),
          deadline: new Date(deadline.getTime() - DAY),
        }),
      );
      const past = new Date(deadline.getTime() + 2 * DAY);

      expect(await harness.campaigns.closeDue(new Date(deadline.getTime() - 1), 10)).toEqual([]);
      expect(await harness.campaigns.closeDue(deadline, 10)).toEqual([first.id]);
      expect(await harness.campaigns.closeDue(past, 10)).toEqual([first.id, later.id]);
      expect(await harness.campaigns.closeDue(past, 1)).toEqual([first.id]);
      await moved(first, { status: 'collecting', collectUntil });
      expect(await harness.campaigns.closeDue(past, 10)).toEqual([later.id]);
    });

    it('finds the campaigns that collected and whose week to pay is over, until settled', async () => {
      const collecting = await ended('collecting');
      const funded = await ended('funded', {
        collectUntil: new Date(collectUntil.getTime() + 60_000),
      });
      await ended('funded', { settledAt: collectUntil });
      await ended('failed', { settledAt: collectUntil });
      await launched();
      const over = new Date(collectUntil.getTime() + DAY);

      expect(await harness.campaigns.settleDue(new Date(collectUntil.getTime() - 1), 10)).toEqual(
        [],
      );
      expect(await harness.campaigns.settleDue(collectUntil, 10)).toEqual([collecting.id]);
      expect(await harness.campaigns.settleDue(over, 10)).toEqual([collecting.id, funded.id]);
      expect(await harness.campaigns.settleDue(over, 1)).toEqual([collecting.id]);
      await moved(funded, { settledAt: over });
      expect(await harness.campaigns.settleDue(over, 10)).toEqual([collecting.id]);
    });

    it('settles a campaign cancelled with its project (#99) at once, until settled', async () => {
      const cancelled = await ended('funded', {
        status: 'cancelled',
        endedAt: minutes(90),
        endedBy: owner,
      });
      // An owner's cancel of a live campaign never collected: nothing to settle.
      await moved(await launched(), { status: 'cancelled', endedAt: minutes(30), endedBy: owner });

      expect(await harness.campaigns.settleDue(minutes(91), 10)).toEqual([cancelled.id]);
      await moved(cancelled, { settledAt: minutes(91) });
      expect(await harness.campaigns.settleDue(minutes(92), 10)).toEqual([]);
      expect(await harness.campaigns.get(cancelled.id)).toMatchObject({
        status: 'cancelled',
        settledAt: minutes(91),
      });
    });

    it('finds the active projects whose campaign is funded, by id, a page at a time (#99)', async () => {
      const first = await ended('funded');
      const second = await ended('funded');
      const third = await ended('funded');
      // Not funded, or in a project that is done.
      await ended('collecting');
      await ended('failed', { settledAt: collectUntil });
      await launched();
      const done = await project('done');
      await moved(await launched([], done), { status: 'funded', collectUntil, endedAt: deadline });

      const ids = [first, second, third].map(({ projectId }) => projectId).sort();
      expect(await harness.campaigns.fundedActiveProjects(null, 10)).toEqual(ids);
      expect(await harness.campaigns.fundedActiveProjects(null, 2)).toEqual(ids.slice(0, 2));
      expect(await harness.campaigns.fundedActiveProjects(ids[1]!, 2)).toEqual(ids.slice(2));
    });

    it('finds the paid pledges a project owes a refund, with their payments as recorded (#99)', async () => {
      const failedOne = await ended('failed', { settledAt: collectUntil });
      const recordedPaid = paid(saved(pledge(failedOne)));
      const unrecorded = paid(saved(pledge(failedOne)));
      const disputed = paid(saved(pledge(failedOne)));
      const done = refunded(saved(pledge(failedOne)));
      await keep(recordedPaid, unrecorded, disputed, done);
      await recorded(failedOne, recordedPaid, { refundedCents: 100 });
      await recorded(failedOne, disputed, { disputeStatus: 'needs_response' });
      const cancelled = await ended('funded', {
        status: 'cancelled',
        endedAt: minutes(90),
        endedBy: owner,
      });
      const backer = paid(saved(pledge(cancelled)));
      const collecting = await ended('collecting');
      await keep(backer, paid(saved(pledge(collecting))));

      expect(await harness.pledges.owedRefunds(failedOne.projectId)).toEqual(
        [
          {
            id: recordedPaid.id,
            currency: 'usd',
            amountCents: 2_500,
            payment: { amountCents: 2_500, refundedCents: 100, grossCents: 2_500, feeCents: 103 },
          },
          { id: unrecorded.id, currency: 'usd', amountCents: 2_500, payment: null },
        ]
          .sort((a, b) => (a.id < b.id ? -1 : 1))
          .map(({ id: _id, ...owed }) => owed),
      );
      expect(await harness.pledges.owedRefunds(cancelled.projectId)).toEqual([
        { currency: 'usd', amountCents: 2_500, payment: null },
      ]);
      expect(await harness.pledges.owedRefunds(collecting.projectId)).toEqual([]);
    });

    it('keeps how a campaign ended, and locks it by id', async () => {
      const film = await ended('failed', { settledAt: collectUntil });
      expect(await harness.campaigns.get(film.id)).toEqual(film);
      expect(await run(() => harness.campaigns.get(film.id, { forUpdate: true }))).toEqual(film);
      const cancelled = await moved(await launched(), {
        status: 'cancelled',
        endedAt: minutes(30),
        endedBy: owner,
      });
      expect(await harness.campaigns.get(cancelled.id)).toEqual(cancelled);
    });

    it('keeps a pledge through its charge and refund, and locks it by id', async () => {
      const campaign = await ended('collecting');
      const active = saved(pledge(campaign));
      await keep(active);

      for (const next of [charging(active), paid(active), refunded(active)]) {
        await run(() => harness.pledges.update(next));
        expect(await harness.pledges.get(active.id)).toEqual(next);
      }
      expect(await run(() => harness.pledges.get(active.id, { forUpdate: true }))).toEqual(
        refunded(active),
      );

      const declined = saved(pledge(campaign));
      await keep(failed(declined));
      await run(() => harness.pledges.update(dropped(declined)));
      expect(await harness.pledges.get(declined.id)).toEqual(dropped(declined));
    });

    it("lists a campaign's pledges by status, the oldest first", async () => {
      const campaign = await launched();
      const older = saved(pledge(campaign, { createdAt: minutes(-30) }));
      const newer = saved(pledge(campaign));
      const pending = pledge(campaign, { createdAt: minutes(-60) });
      await keep(newer, older, pending, cancelled(saved(pledge(campaign))));
      await keep(saved(pledge(await launched())));

      expect(await harness.pledges.listByStatus(campaign.id, ['active'])).toEqual([older, newer]);
      expect(await harness.pledges.listByStatus(campaign.id, ['active', 'pending'])).toEqual([
        pending,
        older,
        newer,
      ]);
      expect(await harness.pledges.listByStatus(campaign.id, ['paid'])).toEqual([]);
    });

    it('counts the pledges in a status across campaigns, for the ops status (#59)', async () => {
      expect(await harness.pledges.countWithStatus('payment_failed')).toBe(0);
      const [one, other] = [await ended('collecting'), await ended('collecting')];
      await keep(
        failed(saved(pledge(one))),
        failed(saved(pledge(one))),
        failed(saved(pledge(other))),
        paid(saved(pledge(other))),
        dropped(saved(pledge(other))),
      );

      expect(await harness.pledges.countWithStatus('payment_failed')).toBe(3);
      expect(await harness.pledges.countWithStatus('paid')).toBe(1);
      expect(await harness.pledges.countWithStatus('refunded')).toBe(0);
    });

    it('finds the pledges still to charge or refund, the longest waiting first', async () => {
      const collecting = await ended('collecting');
      const funded = await ended('funded');
      const failedOne = await ended('failed', { settledAt: collectUntil });
      const live = await launched();
      const toCharge = { ...saved(pledge(collecting)), updatedAt: minutes(12) };
      const stuck = charging(saved(pledge(collecting)), minutes(11));
      const late = { ...saved(pledge(funded)), updatedAt: minutes(13) };
      const toRefund = paid(saved(pledge(failedOne)), minutes(10));
      await keep(
        toCharge,
        stuck,
        late,
        toRefund,
        // Done, or not due: paid in a campaign that collects, declined and waiting for its
        // backer, refunded, and active in a live campaign.
        paid(saved(pledge(collecting))),
        failed(saved(pledge(collecting))),
        refunded(saved(pledge(failedOne))),
        saved(pledge(live)),
      );

      expect(await harness.pledges.unfinished(10)).toEqual([
        { pledgeId: toRefund.id, work: 'refund' },
        { pledgeId: stuck.id, work: 'charge' },
        { pledgeId: toCharge.id, work: 'charge' },
        { pledgeId: late.id, work: 'charge' },
      ]);
      expect(await harness.pledges.unfinished(2)).toEqual([
        { pledgeId: toRefund.id, work: 'refund' },
        { pledgeId: stuck.id, work: 'charge' },
      ]);
    });

    it('finds a pledge by its pay Checkout, and keeps one pledge per payment and per pay Checkout', async () => {
      const campaign = await ended('collecting');
      const declined = {
        ...failed(saved(pledge(campaign))),
        payCheckoutSessionId: 'cs_test_pay1',
        payCheckoutExpiresAt: minutes(24 * 60),
        payAttempts: 1,
      };
      await keep(declined);

      expect(await harness.pledges.byPayCheckoutSession('cs_test_pay1')).toEqual(declined);
      expect(
        await run(() => harness.pledges.byPayCheckoutSession('cs_test_pay1', { forUpdate: true })),
      ).toEqual(declined);
      expect(await harness.pledges.byPayCheckoutSession('cs_test_none')).toBeNull();

      await expect(
        keep({ ...charging(saved(pledge(campaign))), paymentIntentId: declined.paymentIntentId }),
      ).rejects.toThrow();
      await expect(
        keep({
          ...failed(saved(pledge(campaign))),
          payCheckoutSessionId: 'cs_test_pay1',
          payCheckoutExpiresAt: minutes(60),
        }),
      ).rejects.toThrow();
    });

    it("lists an address's pledges in every campaign, oldest first, and no one else's (#58)", async () => {
      const campaign = await launched();
      const other = await launched();
      const first = pledge(campaign, { email: 'grace@example.com' });
      const second = pledge(other, {
        email: 'grace@example.com',
        createdAt: minutes(1),
        updatedAt: minutes(1),
      });
      const someoneElse = pledge(campaign);
      await keep(second, first, someoneElse);

      expect(await harness.pledges.listByEmail('grace@example.com')).toEqual([first, second]);
      expect(await harness.pledges.listByEmail('nobody@example.com')).toEqual([]);
    });

    it('forgets the email of pledges never charged once their campaign ended before a time (#58)', async () => {
      const cutoff = new Date(deadline.getTime() + 1);
      const funded = await ended('funded');
      const failedCampaign = await ended('failed');
      const endedAtCutoff = await ended('failed', { endedAt: cutoff });
      const collecting = await ended('collecting');
      const stillLive = await launched();
      const forgotten = [
        { ...pledge(funded), status: 'expired' as const, updatedAt: minutes(61) },
        cancelled(saved(pledge(funded))),
        dropped(saved(pledge(funded))),
        released(saved(pledge(failedCampaign))),
      ];
      const kept = [
        paid(saved(pledge(funded))),
        refunded(saved(pledge(funded))),
        released(saved(pledge(endedAtCutoff))),
        cancelled(saved(pledge(collecting))),
        cancelled(saved(pledge(stillLive))),
      ];
      await keep(...forgotten, ...kept);

      // A sweep, like the other purges: one statement, needing no unit of work.
      expect(await harness.pledges.forgetUnchargedEmails(cutoff)).toBe(4);
      for (const one of forgotten) {
        expect(await harness.pledges.get(one.id)).toEqual({ ...one, email: null });
      }
      for (const one of kept) expect(await harness.pledges.get(one.id)).toEqual(one);
      expect(await harness.pledges.forgetUnchargedEmails(cutoff)).toBe(0);
    });
  });
}
