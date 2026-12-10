import { beforeEach, describe, expect, it } from 'vitest';
import {
  Conflict,
  Forbidden,
  InvalidState,
  NotFound,
  PreconditionFailed,
  Validation,
} from '../domain/errors.js';
import type { Project } from '../domain/projects.js';
import type { Actor } from '../domain/users.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import {
  campaignInput,
  launchCampaign,
  pledgeWithCard,
  readyToBack,
} from '../testing/campaigns.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { FakePayments } from '../testing/payments.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';

const DAY = 24 * 60 * 60_000;

describe('CampaignService', () => {
  let clock: FixedClock;
  let logger: MemoryLogger;
  let ids: SequentialIds;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  let stripe: FakePayments;
  /** Owns the project. */
  let ada: Actor;
  /** A member. */
  let grace: Actor;
  let project: Project;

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
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  function agent(actor: Actor): Actor {
    return { userId: actor.userId, via: 'claude_code', projectId: project.id };
  }

  function events(type: string) {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()]
      .filter((event) => event.type === type)
      .map(({ audience, payload }) => ({ audience, payload }));
  }

  /** The key of the agreement's source that is paid through Troupe. */
  async function backingKey(): Promise<string> {
    const agreement = await memory.agreementRepository.current(project.id);
    const source = agreement?.sources.find(({ kind }) => kind === 'through_troupe');
    if (source === undefined) throw new Error('No backing through Troupe was agreed.');
    return source.key;
  }

  describe('save', () => {
    it('drafts the campaign as an owner, giving each reward an id, and tells the members', async () => {
      const input = campaignInput(clock.now(), {
        rewards: [
          { title: '  Your name in the credits ', minimumCents: 2_500, limit: 2 },
          { title: 'A signed poster', description: 'Printed once.', minimumCents: 10_000 },
        ],
      });

      const { view, created } = await memory.campaigns.save(ada, project.id, input, null);

      expect(created).toBe(true);
      expect(view.campaign).toEqual({
        id: expect.any(String) as string,
        projectId: project.id,
        status: 'draft',
        goalCents: 100_000,
        deadline: input.deadline,
        sourceKey: null,
        currency: null,
        launchedAt: null,
        launchedBy: null,
        collectUntil: null,
        endedAt: null,
        endedBy: null,
        settledAt: null,
        rewards: [
          {
            id: expect.any(String) as string,
            title: 'Your name in the credits',
            description: null,
            minimumCents: 2_500,
            limit: 2,
          },
          {
            id: expect.any(String) as string,
            title: 'A signed poster',
            description: 'Printed once.',
            minimumCents: 10_000,
            limit: null,
          },
        ],
        version: 1,
        createdBy: ada.userId,
        createdAt: clock.now(),
        updatedAt: clock.now(),
      });
      // No agreement yet, so no currency either.
      expect(view.currency).toBeNull();
      expect(view.totals).toMatchObject({ backers: 0, pledgedCents: 0 });
      expect(view.referrals).toEqual([]);
      expect(events('campaign.created')).toEqual([
        {
          audience: { kind: 'members' },
          payload: { campaignId: view.campaign.id, version: 1 },
        },
      ]);
    });

    it('changes the draft as of its version, keeping the rewards it names, and nothing for the same draft', async () => {
      const first = campaignInput(clock.now(), {
        rewards: [
          { title: 'Credits', minimumCents: 2_500 },
          { title: 'Poster', minimumCents: 10_000 },
        ],
      });
      const { view: drafted } = await memory.campaigns.save(ada, project.id, first, null);
      const [credits] = drafted.campaign.rewards;
      clock.advance({ minutes: 5 });

      const second = {
        ...first,
        goalCents: 250_000,
        rewards: [
          { title: 'Signed visit', minimumCents: 50_000, limit: 1 },
          { id: credits!.id, title: 'Your name in the credits', minimumCents: 2_500 },
        ],
      };
      const { view: changed, created } = await memory.campaigns.save(ada, project.id, second, 1);

      expect(created).toBe(false);
      expect(changed.campaign).toMatchObject({ goalCents: 250_000, version: 2 });
      expect(changed.campaign.updatedAt).toEqual(clock.now());
      expect(changed.campaign.rewards).toEqual([
        {
          id: expect.any(String) as string,
          title: 'Signed visit',
          description: null,
          minimumCents: 50_000,
          limit: 1,
        },
        { ...credits, title: 'Your name in the credits' },
      ]);
      expect(await memory.campaignRepository.byProject(project.id)).toEqual(changed.campaign);

      // The same draft, each reward named by its id, as the client sends it back.
      const same = { ...second, rewards: changed.campaign.rewards };
      const again = await memory.campaigns.save(ada, project.id, same, 2);
      expect(again.view.campaign).toEqual(changed.campaign);
      expect(events('campaign.updated').map(({ payload }) => payload)).toEqual([
        { campaignId: changed.campaign.id, version: 2 },
      ]);
    });

    it('refuses a second campaign, a version of none, a stale version and a live one', async () => {
      const input = campaignInput(clock.now());
      await expect(memory.campaigns.save(ada, project.id, input, 1)).rejects.toMatchObject({
        code: 'campaign_not_found',
      });
      await memory.campaigns.save(ada, project.id, input, null);

      await expect(memory.campaigns.save(ada, project.id, input, null)).rejects.toBeInstanceOf(
        Conflict,
      );
      await expect(memory.campaigns.save(ada, project.id, input, null)).rejects.toMatchObject({
        code: 'campaign_exists',
      });
      await expect(memory.campaigns.save(ada, project.id, input, 2)).rejects.toBeInstanceOf(
        PreconditionFailed,
      );

      await readyToBack(memory, project, ada, grace);
      await memory.campaigns.launch(ada, project.id, 1);
      const live = memory.campaigns.save(ada, project.id, { ...input, goalCents: 500 }, 2);
      await expect(live).rejects.toBeInstanceOf(InvalidState);
      await expect(live).rejects.toMatchObject({ code: 'campaign_live' });
    });

    it('reports every rule a draft breaks at once', async () => {
      const broken = memory.campaigns.save(
        ada,
        project.id,
        {
          goalCents: 50,
          deadline: new Date(clock.now().getTime() + 60 * 60_000),
          rewards: [{ title: ' ', minimumCents: 50 }],
        },
        null,
      );

      await expect(broken).rejects.toBeInstanceOf(Validation);
      const error = (await broken.catch((e: unknown) => e)) as Validation;
      expect(error.code).toBe('campaign_invalid');
      expect(error.fieldErrors.map(({ path, code }) => [path, code])).toEqual([
        ['goalCents', 'goal_invalid'],
        ['deadline', 'deadline_too_soon'],
        ['rewards.0.title', 'title_empty'],
        ['rewards.0.minimumCents', 'minimum_invalid'],
      ]);
      expect(await memory.campaignRepository.byProject(project.id)).toBeNull();
    });

    it('lets only owners write it, and only in the web app', async () => {
      const input = campaignInput(clock.now());

      await expect(memory.campaigns.save(grace, project.id, input, null)).rejects.toMatchObject({
        code: 'not_allowed',
      });
      await expect(
        memory.campaigns.save(agent(ada), project.id, input, null),
      ).rejects.toBeInstanceOf(Forbidden);
      expect(await memory.campaignRepository.byProject(project.id)).toBeNull();
    });
  });

  describe('launch', () => {
    it("launches a draft once the agreement takes backing through Troupe, in the agreement's currency", async () => {
      await readyToBack(memory, project, ada, grace);
      const { view } = await memory.campaigns.save(
        ada,
        project.id,
        campaignInput(clock.now()),
        null,
      );
      // While a draft, it reads in the agreement's currency.
      expect(view.currency).toBe('usd');
      clock.advance({ hours: 1 });

      const launched = await memory.campaigns.launch(ada, project.id, 1);

      expect(launched.campaign).toEqual({
        ...view.campaign,
        status: 'live',
        sourceKey: await backingKey(),
        currency: 'usd',
        launchedAt: clock.now(),
        launchedBy: ada.userId,
        version: 2,
        updatedAt: clock.now(),
      });
      expect(launched.currency).toBe('usd');
      expect(events('campaign.launched')).toEqual([
        {
          audience: { kind: 'members' },
          payload: {
            campaignId: view.campaign.id,
            version: 2,
            goalCents: 100_000,
            currency: 'usd',
            deadline: view.campaign.deadline.toISOString(),
          },
        },
      ]);
    });

    it('refuses before the project is active, and when its terms keep no backing through Troupe', async () => {
      await memory.campaigns.save(ada, project.id, campaignInput(clock.now()), null);
      await expect(memory.campaigns.launch(ada, project.id, 1)).rejects.toMatchObject({
        code: 'project_not_active',
      });

      // Terms whose only source is each member's own channels, kept.
      const proposal = await memory.terms.propose(ada, project.id, {
        deliverables: [],
        split: [
          { userId: ada.userId, bps: 5_000 },
          { userId: grace.userId, bps: 5_000 },
        ],
      });
      await memory.terms.accept(grace, project.id, proposal.version);
      await memory.lifecycle.activate(ada, project.id);

      await expect(memory.campaigns.launch(ada, project.id, 1)).rejects.toMatchObject({
        code: 'backing_not_agreed',
      });
      expect((await memory.campaignRepository.byProject(project.id))?.status).toBe('draft');
    });

    it('refuses while open terms would change its currency', async () => {
      await readyToBack(memory, project, ada, grace);
      await memory.campaigns.save(ada, project.id, campaignInput(clock.now()), null);
      const agreement = await memory.agreementRepository.current(project.id);
      await memory.terms.propose(grace, project.id, {
        basedOnVersion: agreement!.version,
        deliverables: [],
        split: [
          { userId: ada.userId, bps: 5_000 },
          { userId: grace.userId, bps: 5_000 },
        ],
        currency: 'cad',
        sources: agreement!.sources.map(({ key, label, kind }) => ({ key, label, kind })),
      });

      await expect(memory.campaigns.launch(ada, project.id, 1)).rejects.toMatchObject({
        code: 'open_terms_conflict',
      });
    });

    it('refuses a stale version, a project without a campaign, anyone but an owner, and without Stripe', async () => {
      await expect(memory.campaigns.launch(ada, project.id, 1)).rejects.toBeInstanceOf(NotFound);
      await readyToBack(memory, project, ada, grace);
      await memory.campaigns.save(ada, project.id, campaignInput(clock.now()), null);

      await expect(memory.campaigns.launch(ada, project.id, 2)).rejects.toMatchObject({
        code: 'stale_version',
      });
      await expect(memory.campaigns.launch(grace, project.id, 1)).rejects.toMatchObject({
        code: 'not_allowed',
      });
      await expect(memory.campaigns.launch(agent(ada), project.id, 1)).rejects.toBeInstanceOf(
        Forbidden,
      );

      const off = createMemoryProjects(identity, { clock, ids, logger }, { payments: null });
      await expect(off.campaigns.launch(ada, project.id, 1)).rejects.toMatchObject({
        code: 'stripe_off',
      });
      expect((await memory.campaignRepository.byProject(project.id))?.status).toBe('draft');
    });
  });

  describe('get', () => {
    it("shows the people in the project what was pledged, per reward and per member's link", async () => {
      const pageToken = await readyToBack(memory, project, ada, grace);
      const { campaign } = await launchCampaign(
        memory,
        ada,
        project.id,
        campaignInput(clock.now()),
      );
      const [credits] = campaign.rewards;
      const graceCode = (await memory.membershipRepository.get(project.id, grace.userId))!.refCode;
      await pledgeWithCard(memory, stripe, pageToken, {
        email: 'backer1@example.com',
        amountCents: 3_000,
        rewardId: credits!.id,
        ref: graceCode,
      });
      await pledgeWithCard(memory, stripe, pageToken, {
        email: 'backer2@example.com',
        amountCents: 1_000,
      });
      // A pledge whose Checkout is still open holds its reward, and counts for nothing yet.
      await memory.pledges.open(pageToken, {
        email: 'backer3@example.com',
        amountCents: 2_500,
        rewardId: credits!.id,
      });

      for (const reader of [ada, grace, agent(grace)]) {
        const view = await memory.campaigns.get(reader, project.id);
        expect(view.totals).toEqual({
          backers: 2,
          pledgedCents: 4_000,
          byReward: new Map([[credits!.id, { backers: 1, pledgedCents: 3_000 }]]),
          byRef: new Map([
            [graceCode, { backers: 1, pledgedCents: 3_000 }],
            [null, { backers: 1, pledgedCents: 1_000 }],
          ]),
          collected: { backers: 0, pledgedCents: 0 },
        });
        expect(view.held).toEqual(new Map([[credits!.id, 2]]));
        expect(view.referrals).toEqual([
          { refCode: graceCode, userId: grace.userId, backers: 1, pledgedCents: 3_000 },
          { refCode: null, userId: null, backers: 1, pledgedCents: 1_000 },
        ]);
        expect(JSON.stringify(view)).not.toContain('backer1@example.com');
      }
    });

    it('is a 404 while the project has none, and closed to someone still joining', async () => {
      await expect(memory.campaigns.get(ada, project.id)).rejects.toMatchObject({
        code: 'campaign_not_found',
      });
      await memory.campaigns.save(ada, project.id, campaignInput(clock.now()), null);
      const alan = await signIn('alan');
      await addMember(memory, project.id, alan.userId, 'joining');

      await expect(memory.campaigns.get(alan, project.id)).rejects.toMatchObject({
        code: 'not_allowed',
      });
      expect((await memory.campaigns.get(grace, project.id)).campaign.status).toBe('draft');
    });

    it('reads in the deadline as it was set, days ahead', async () => {
      const deadline = new Date(clock.now().getTime() + 10 * DAY);
      await memory.campaigns.save(ada, project.id, campaignInput(clock.now(), { deadline }), null);

      expect((await memory.campaigns.get(ada, project.id)).campaign.deadline).toEqual(deadline);
    });
  });
});
