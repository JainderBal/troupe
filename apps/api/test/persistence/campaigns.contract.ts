import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Campaign, Pledge, Reward } from '../../src/domain/campaigns.js';
import type { CampaignRepository } from '../../src/repositories/campaigns.js';
import type { PledgeRepository } from '../../src/repositories/pledges.js';
import type { ProjectRepository } from '../../src/repositories/projects.js';
import { UnitOfWorkRequiredError, type UnitOfWork } from '../../src/repositories/unit-of-work.js';
import type { UserRepository } from '../../src/repositories/users.js';

export interface CampaignHarness {
  readonly campaigns: CampaignRepository;
  readonly pledges: PledgeRepository;
  readonly unitOfWork: UnitOfWork;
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

    async function project(): Promise<string> {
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
          status: 'active',
          activatedAt: at,
          completedAt: null,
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
    async function launched(rewards: readonly Reward[] = []): Promise<Campaign> {
      const made = draft(await project(), rewards);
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

    async function keep(...kept: Pledge[]): Promise<void> {
      await run(async () => {
        for (const one of kept) await harness.pledges.insert(one);
      });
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

    it("adds up a campaign's active pledges: in all, per reward and per ref code", async () => {
      const campaign = await launched([reward(1), reward(2)]);
      const [signed, credit] = campaign.rewards as [Reward, Reward];
      const other = await launched();
      await keep(
        saved(pledge(campaign, { rewardId: signed.id, refCode: 'ADA22222', amountCents: 5_000 })),
        saved(pledge(campaign, { rewardId: signed.id, refCode: 'GRACE234', amountCents: 2_500 })),
        saved(pledge(campaign, { refCode: 'ADA22222', amountCents: 1_000 })),
        saved(pledge(campaign, { rewardId: credit.id, amountCents: 3_000 })),
        // Pending, expired and cancelled pledges count for nothing, nor do another campaign's.
        pledge(campaign, { rewardId: signed.id, refCode: 'ADA22222', amountCents: 9_000 }),
        pledge(campaign, { status: 'expired', amountCents: 9_000 }),
        cancelled(saved(pledge(campaign, { refCode: 'ADA22222', amountCents: 9_000 }))),
        saved(pledge(other, { refCode: 'ADA22222', amountCents: 9_000 })),
      );

      expect(await harness.pledges.totals(campaign.id)).toEqual({
        backers: 4,
        pledgedCents: 11_500,
        byReward: new Map([
          [signed.id, { backers: 2, pledgedCents: 7_500 }],
          [credit.id, { backers: 1, pledgedCents: 3_000 }],
        ]),
        byRef: new Map([
          ['ADA22222', { backers: 2, pledgedCents: 6_000 }],
          ['GRACE234', { backers: 1, pledgedCents: 2_500 }],
          [null, { backers: 1, pledgedCents: 3_000 }],
        ]),
      });
      expect(await harness.pledges.totals((await launched()).id)).toEqual({
        backers: 0,
        pledgedCents: 0,
        byReward: new Map(),
        byRef: new Map(),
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
      );

      expect(await harness.pledges.held(campaign.id, at)).toEqual(new Map([[signed.id, 2]]));
      expect(await harness.pledges.held(campaign.id, minutes(119))).toEqual(
        new Map([[signed.id, 2]]),
      );
      expect(await harness.pledges.held(campaign.id, minutes(120))).toEqual(
        new Map([[signed.id, 1]]),
      );
      expect(await harness.pledges.held((await launched()).id, at)).toEqual(new Map());
    });

    it("counts the active pledges a ref code brought to the project's campaign", async () => {
      const campaign = await launched();
      const other = await launched();
      await keep(
        saved(pledge(campaign, { refCode: 'ADA22222' })),
        saved(pledge(campaign, { refCode: 'ADA22222' })),
        pledge(campaign, { refCode: 'ADA22222' }),
        cancelled(saved(pledge(campaign, { refCode: 'ADA22222' }))),
        saved(pledge(campaign, { refCode: 'GRACE234' })),
        saved(pledge(other, { refCode: 'ADA22222' })),
      );

      expect(await harness.pledges.countReferred(campaign.projectId, 'ADA22222')).toBe(2);
      expect(await harness.pledges.countReferred(campaign.projectId, 'GRACE234')).toBe(1);
      expect(await harness.pledges.countReferred(campaign.projectId, 'BABBAGE2')).toBe(0);
      expect(await harness.pledges.countReferred(await project(), 'ADA22222')).toBe(0);
    });
  });
}
