import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  assertRewardLeft,
  assertTakingPledges,
  type Campaign,
  type CampaignInput,
  campaignLock,
  cancellable,
  checkPledge,
  holdsReward,
  isPledgeToken,
  launchCampaign,
  type LaunchContext,
  MAX_REWARDS,
  pageCampaign,
  parseCampaign,
  PLEDGE_HOLD_GRACE_MS,
  PLEDGE_STATUSES,
  type PledgeChange,
  pledgesCloseAt,
  type PledgeStatus,
  pledgeTransition,
  rewardLeft,
  sameDraft,
  totalsOf,
} from './campaigns.js';
import { InvalidState, Validation } from './errors.js';
import type { RevenueSource } from './terms.js';

const now = new Date('2026-12-10T10:00:00.000Z');
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const ada = '00000000-0000-7000-8000-000000000001';
const reward1 = '00000000-0000-7000-8000-0000000000a1';
const reward2 = '00000000-0000-7000-8000-0000000000a2';
const backing = '00000000-0000-7000-8000-0000000000b1';
const sales = '00000000-0000-7000-8000-0000000000b2';

function ids(): () => string {
  let next = 0;
  return () => {
    next += 1;
    return `00000000-0000-7000-8000-0000000001${String(next).padStart(2, '0')}`;
  };
}

function input(changes: Partial<CampaignInput> = {}): CampaignInput {
  return {
    goalCents: 500_000,
    deadline: new Date(now.getTime() + 30 * DAY),
    rewards: [{ title: 'Signed print', minimumCents: 2_500, limit: 100 }],
    ...changes,
  };
}

const rules = { now, rewardIds: new Set<string>(), newId: ids() };

function campaign(changes: Partial<Campaign> = {}): Campaign {
  return {
    id: '00000000-0000-7000-8000-0000000000c1',
    projectId: '00000000-0000-7000-8000-0000000000d1',
    status: 'draft',
    goalCents: 500_000,
    deadline: new Date(now.getTime() + 30 * DAY),
    sourceKey: null,
    currency: null,
    launchedAt: null,
    launchedBy: null,
    collectUntil: null,
    endedAt: null,
    endedBy: null,
    settledAt: null,
    rewards: [
      { id: reward1, title: 'Signed print', description: null, minimumCents: 2_500, limit: 2 },
      { id: reward2, title: 'Thanks', description: null, minimumCents: 500, limit: null },
    ],
    version: 1,
    createdBy: ada,
    createdAt: now,
    updatedAt: now,
    ...changes,
  };
}

function source(key: string, kind: RevenueSource['kind']): RevenueSource {
  return { key, label: key === backing ? 'Backing' : 'Sales', kind, receiverId: null };
}

const agreed = {
  currency: 'usd' as const,
  sources: [source('own_channels', 'kept'), source(backing, 'through_troupe')],
  releaseDate: '2027-03-01' as string | null,
};

function launch(changes: Partial<LaunchContext> = {}, of: Campaign = campaign()): Campaign {
  return launchCampaign(of, {
    projectStatus: 'active',
    agreement: agreed,
    openTerms: null,
    at: now,
    actorId: ada,
    ...changes,
  });
}

function codes(run: () => unknown): (string | undefined)[] {
  try {
    run();
  } catch (error) {
    if (error instanceof Validation) return error.fieldErrors.map(({ code }) => code);
    throw error;
  }
  throw new Error('Expected a Validation error.');
}

describe('parseCampaign', () => {
  it('cleans the rewards and gives new ones an id', () => {
    const draft = parseCampaign(
      input({
        sourceKey: backing,
        rewards: [
          { title: '  Signed\nprint ', description: ' Posted \r\nworldwide ', minimumCents: 2_500 },
          { title: 'Thanks', description: '   ', minimumCents: 100, limit: 1 },
        ],
      }),
      { ...rules, newId: ids() },
    );
    expect(draft).toEqual({
      goalCents: 500_000,
      deadline: new Date(now.getTime() + 30 * DAY),
      sourceKey: backing,
      rewards: [
        {
          id: '00000000-0000-7000-8000-000000000101',
          title: 'Signed print',
          description: 'Posted \nworldwide',
          minimumCents: 2_500,
          limit: null,
        },
        {
          id: '00000000-0000-7000-8000-000000000102',
          title: 'Thanks',
          description: null,
          minimumCents: 100,
          limit: 1,
        },
      ],
    });
  });

  it("keeps the ids of the draft's rewards it names, and takes no source by default", () => {
    const draft = parseCampaign(
      input({ rewards: [{ id: reward2, title: 'Thanks', minimumCents: 500 }] }),
      { ...rules, rewardIds: new Set([reward1, reward2]) },
    );
    expect(draft.sourceKey).toBeNull();
    expect(draft.rewards.map(({ id }) => id)).toEqual([reward2]);
  });

  it('takes the extremes of every range', () => {
    const draft = parseCampaign(
      input({
        goalCents: 100_000_000,
        deadline: new Date(now.getTime() + DAY),
        sourceKey: 'own_channels',
        rewards: [
          { title: 'x'.repeat(80), description: 'y'.repeat(1_000), minimumCents: 100, limit: 1 },
          { title: 'Top', minimumCents: 1_000_000, limit: 100_000 },
        ],
      }),
      rules,
    );
    expect(draft.goalCents).toBe(100_000_000);
    expect(parseCampaign(input({ goalCents: 100 }), rules).goalCents).toBe(100);
  });

  it('reports every broken rule at once', () => {
    expect(
      codes(() =>
        parseCampaign(
          {
            goalCents: 99,
            deadline: new Date(now.getTime() + DAY - 1),
            sourceKey: 'backing',
            rewards: [
              { id: reward1, title: ' \n ', minimumCents: 99, limit: 0 },
              {
                id: reward1,
                title: 'x'.repeat(81),
                description: 'y'.repeat(1_001),
                minimumCents: 1_000_001,
                limit: 100_001,
              },
              { title: 'Fine', minimumCents: 250.5, limit: 1.5 },
            ],
          },
          { ...rules, rewardIds: new Set([reward1]) },
        ),
      ),
    ).toEqual([
      'goal_invalid',
      'deadline_too_soon',
      'source_unknown',
      'title_empty',
      'minimum_invalid',
      'limit_invalid',
      'reward_repeated',
      'title_too_long',
      'description_too_long',
      'minimum_invalid',
      'limit_invalid',
      'minimum_invalid',
      'limit_invalid',
    ]);
  });

  it.each([
    [100_000_001, 'goal_invalid'],
    [1_000.5, 'goal_invalid'],
  ])('refuses a goal of %d cents', (goalCents, code) => {
    expect(codes(() => parseCampaign(input({ goalCents }), rules))).toEqual([code]);
  });

  it('refuses a reward the draft never had, and more than ten rewards', () => {
    expect(
      codes(() =>
        parseCampaign(
          input({ rewards: [{ id: reward1, title: 'Print', minimumCents: 500 }] }),
          rules,
        ),
      ),
    ).toEqual(['reward_unknown']);
    const rewards = Array.from({ length: MAX_REWARDS + 1 }, (_, index) => ({
      title: `Reward ${index}`,
      minimumCents: 500,
    }));
    expect(codes(() => parseCampaign(input({ rewards }), rules))).toEqual(['too_many_rewards']);
  });

  it('names the only broken rule in its message', () => {
    expect(() => parseCampaign(input({ goalCents: 50 }), rules)).toThrow(/A goal is from 1 to/);
  });
});

describe('sameDraft', () => {
  const current = campaign();
  const draft = {
    goalCents: current.goalCents,
    deadline: new Date(current.deadline.getTime()),
    sourceKey: current.sourceKey,
    rewards: current.rewards.map((reward) => ({ ...reward })),
  };

  it('is the same draft when every field is', () => {
    expect(sameDraft(current, draft)).toBe(true);
  });

  it.each([
    ['goal', { goalCents: 1_000 }],
    ['deadline', { deadline: new Date(current.deadline.getTime() + 1) }],
    ['source', { sourceKey: backing }],
    ['rewards', { rewards: current.rewards.slice(1) }],
    ['a reward', { rewards: [current.rewards[0]!, { ...current.rewards[1]!, limit: 3 }] }],
  ])('is another draft with another %s', (_, changes) => {
    expect(sameDraft(current, { ...draft, ...changes })).toBe(false);
  });
});

describe('launchCampaign', () => {
  it("goes live in the agreement's currency, under its only source paid through Troupe", () => {
    expect(launch()).toEqual({
      ...campaign(),
      status: 'live',
      sourceKey: backing,
      currency: 'usd',
      launchedAt: now,
      launchedBy: ada,
      version: 2,
      updatedAt: now,
    });
  });

  it('counts under the source the owners named, among several', () => {
    const agreement = { ...agreed, sources: [...agreed.sources, source(sales, 'through_troupe')] };
    expect(launch({ agreement }, campaign({ sourceKey: sales })).sourceKey).toBe(sales);
    expect(() => launch({ agreement })).toThrow(
      expect.objectContaining({ code: 'backing_source_unclear' }),
    );
  });

  it.each([
    ['a forming project', { projectStatus: 'forming' as const }, 'project_not_active'],
    ['no agreement', { agreement: null }, 'backing_not_agreed'],
    [
      'no source paid through Troupe',
      { agreement: { ...agreed, sources: [source('own_channels', 'kept')] } },
      'backing_not_agreed',
    ],
    [
      'no release date (#99)',
      { agreement: { ...agreed, releaseDate: null } },
      'release_date_missing',
    ],
    [
      'a deadline under a day away',
      { at: new Date(now.getTime() + 29 * DAY + 1) },
      'deadline_too_soon',
    ],
    [
      'a deadline over 60 days away',
      { at: new Date(now.getTime() - 30 * DAY - 1) },
      'deadline_too_late',
    ],
    [
      'open terms in another currency',
      { openTerms: { ...agreed, currency: 'eur' as const } },
      'open_terms_conflict',
    ],
    [
      'open terms that keep the source but not paid through Troupe',
      { openTerms: { ...agreed, sources: [source(backing, 'kept')] } },
      'open_terms_conflict',
    ],
    [
      'open terms without a release date (#99)',
      { openTerms: { ...agreed, releaseDate: null } },
      'open_terms_conflict',
    ],
  ])('refuses with %s', (_, changes, code) => {
    expect(() => launch(changes)).toThrow(expect.objectContaining({ code }));
    expect(() => launch(changes)).toThrow(InvalidState);
  });

  it('launches with exactly a day, or exactly 60, to go', () => {
    expect(launch({ at: new Date(now.getTime() + 29 * DAY) }).status).toBe('live');
    expect(launch({ at: new Date(now.getTime() - 30 * DAY) }).status).toBe('live');
  });

  it('refuses a source the agreement lacks, or that it keeps another way', () => {
    expect(() => launch({}, campaign({ sourceKey: sales }))).toThrow(
      expect.objectContaining({ code: 'backing_not_agreed' }),
    );
    expect(() => launch({}, campaign({ sourceKey: 'own_channels' }))).toThrow(
      expect.objectContaining({ code: 'backing_not_agreed' }),
    );
  });

  it('launches once, with open terms that keep to the lock', () => {
    const live = launch({ openTerms: agreed });
    expect(() => launch({}, live)).toThrow(expect.objectContaining({ code: 'campaign_live' }));
  });
});

describe('campaignLock', () => {
  it('holds the terms to a launched campaign, and to nothing before', () => {
    expect(campaignLock(null)).toBeNull();
    expect(campaignLock(campaign({ sourceKey: backing }))).toBeNull();
    expect(campaignLock(launch())).toEqual({
      currency: 'usd',
      sourceKey: backing,
      releaseDate: true,
    });
  });

  it('keeps a release date while the campaign holds money, or may yet (#99)', () => {
    const live = launch();
    const keeps = (status: Campaign['status']) =>
      campaignLock({ ...live, status })?.releaseDate ?? null;
    expect(
      ['live', 'collecting', 'funded'].map((status) => keeps(status as Campaign['status'])),
    ).toEqual([true, true, true]);
    expect(['failed', 'cancelled'].map((status) => keeps(status as Campaign['status']))).toEqual([
      false,
      false,
    ]);
  });
});

describe('pledgeTransition', () => {
  const allowed: Record<string, string> = {
    'pending complete': 'active',
    'pending expire': 'expired',
    'pending release': 'released',
    'active cancel': 'cancelled',
    'active release': 'released',
    'active charge': 'charging',
    'charging succeed': 'paid',
    'charging fail': 'payment_failed',
    'charging release': 'released',
    'paid refund': 'refunded',
    'payment_failed succeed': 'paid',
    'payment_failed drop': 'dropped',
  };
  const changes: readonly PledgeChange[] = [
    'complete',
    'expire',
    'cancel',
    'release',
    'charge',
    'succeed',
    'fail',
    'drop',
    'refund',
  ];
  it.each(PLEDGE_STATUSES.flatMap((status) => changes.map((change) => [status, change] as const)))(
    '%s, then %s',
    (status, change) => {
      expect(pledgeTransition(status, change)).toBe(allowed[`${status} ${change}`] ?? null);
    },
  );
});

describe('checkPledge', () => {
  const live = launch();

  it('takes an address in lowercase, the amount, and the reward', () => {
    expect(
      checkPledge(live, { email: '  Ada@Example.COM ', amountCents: 2_500, rewardId: reward1 }),
    ).toEqual({ email: 'ada@example.com', amountCents: 2_500, reward: live.rewards[0] });
    expect(checkPledge(live, { email: 'ada@example.com', amountCents: 100 }).reward).toBeNull();
  });

  it('reports every broken rule at once', () => {
    expect(
      codes(() => checkPledge(live, { email: 'ada', amountCents: 99, rewardId: reward2 })),
    ).toEqual(['email_invalid', 'amount_invalid']);
    expect(
      codes(() => checkPledge(live, { email: 'ada@example.com', amountCents: 1_000_001 })),
    ).toEqual(['amount_invalid']);
    expect(
      codes(() =>
        checkPledge(live, { email: 'ada@example.com', amountCents: 500, rewardId: backing }),
      ),
    ).toEqual(['reward_unknown']);
  });

  it("refuses less than the reward's minimum, saying what it is", () => {
    expect(() =>
      checkPledge(live, { email: 'ada@example.com', amountCents: 2_499, rewardId: reward1 }),
    ).toThrow('This reward takes a pledge of at least $25.00.');
  });

  it('takes exactly the amounts within the range and above the minimum', () => {
    fc.assert(
      fc.property(fc.integer({ min: -10, max: 1_000_010 }), (amountCents) => {
        const ok = amountCents >= 2_500 && amountCents <= 1_000_000;
        const run = () =>
          checkPledge(live, { email: 'ada@example.com', amountCents, rewardId: reward1 });
        if (ok) expect(run().amountCents).toBe(amountCents);
        else expect(run).toThrow(Validation);
      }),
    );
  });
});

describe('taking pledges', () => {
  const live = launch();
  const closes = pledgesCloseAt(live);

  it('closes an hour before the deadline', () => {
    expect(closes).toEqual(new Date(live.deadline.getTime() - HOUR));
    expect(() => assertTakingPledges(live, closes)).not.toThrow();
    expect(() => assertTakingPledges(live, new Date(closes.getTime() + 1))).toThrow(
      expect.objectContaining({ code: 'pledges_closed' }),
    );
  });

  it('takes none for a draft, or without a campaign', () => {
    for (const none of [campaign(), null]) {
      expect(() => assertTakingPledges(none, now)).toThrow(
        expect.objectContaining({ code: 'campaign_not_live' }),
      );
    }
  });
});

describe('holding rewards', () => {
  const expires = new Date(now.getTime() + 30 * 60_000);

  it.each([
    ['active', expires, now, true],
    ['active', expires, new Date(expires.getTime() + DAY), true],
    ['pending', expires, now, true],
    ['pending', expires, new Date(expires.getTime() + PLEDGE_HOLD_GRACE_MS - 1), true],
    ['pending', expires, new Date(expires.getTime() + PLEDGE_HOLD_GRACE_MS), false],
    ['expired', expires, now, false],
    ['cancelled', expires, now, false],
    ['charging', expires, now, true],
    ['paid', expires, now, true],
    ['payment_failed', expires, now, true],
    ['released', expires, now, false],
    ['dropped', expires, now, false],
    ['refunded', expires, now, false],
  ] as const)('a %s pledge whose Checkout ends at %s, at %s: %s', (status, at, when, holds) => {
    expect(holdsReward({ status, checkoutExpiresAt: at }, when)).toBe(holds);
  });

  it('counts down a limit, and never below nothing', () => {
    const [print, thanks] = campaign().rewards;
    expect(rewardLeft(print!, 0)).toBe(2);
    expect(rewardLeft(print!, 5)).toBe(0);
    expect(rewardLeft(thanks!, 1_000)).toBeNull();
    expect(() => assertRewardLeft(print!, 1)).not.toThrow();
    expect(() => assertRewardLeft(print!, 2)).toThrow(
      expect.objectContaining({ code: 'reward_gone' }),
    );
    expect(() => assertRewardLeft(thanks!, 1_000)).not.toThrow();
  });
});

describe('cancellable', () => {
  const live = launch();
  it.each([
    ['active', live, now, true],
    ['active', live, new Date(live.deadline.getTime() - 1), true],
    ['active', live, live.deadline, false],
    ['pending', live, now, false],
    ['cancelled', live, now, false],
    ['active', campaign(), now, false],
    ['active', { ...live, status: 'cancelled' }, now, false],
    ['charging', { ...live, status: 'collecting' }, now, false],
    ['paid', { ...live, status: 'funded' }, now, false],
  ] as const)('a %s pledge: %s', (status, of, at, expected) => {
    expect(cancellable({ status }, of, at)).toBe(expected);
  });
});

describe('pageCampaign', () => {
  const none = { backers: 0, pledgedCents: 0 };

  it('shows nothing of a draft', () => {
    expect(pageCampaign(campaign(), { ...none, collected: none }, new Map())).toBeNull();
  });

  it("shows a live campaign's progress, and what's left of each reward", () => {
    const live = launch();
    expect(
      pageCampaign(
        live,
        { backers: 3, pledgedCents: 7_500, collected: none },
        new Map([[reward1, 1]]),
      ),
    ).toEqual({
      status: 'live',
      goalCents: 500_000,
      currency: 'usd',
      pledgedCents: 7_500,
      backers: 3,
      collectedCents: 0,
      deadline: live.deadline,
      pledgesCloseAt: pledgesCloseAt(live),
      rewards: [
        { ...live.rewards[0], left: 1 },
        { ...live.rewards[1], left: null },
      ],
    });
  });

  it('shows how a campaign ended, with what it collected', () => {
    const failed: Campaign = { ...launch(), status: 'failed', endedAt: now };
    const totals = {
      backers: 2,
      pledgedCents: 5_000,
      collected: { backers: 1, pledgedCents: 2_500 },
    };
    expect(pageCampaign(failed, totals, new Map())).toMatchObject({
      status: 'failed',
      backers: 2,
      pledgedCents: 5_000,
      collectedCents: 2_500,
    });
  });
});

describe('totalsOf', () => {
  const group = (status: PledgeStatus, rewardId: string | null, refCode: string | null) => ({
    status,
    rewardId,
    refCode,
    backers: 1,
    pledgedCents: 1_000,
  });

  it('counts the pledges that stand, and what the paid ones collected', () => {
    const totals = totalsOf([
      group('active', reward1, 'ada'),
      group('charging', reward1, null),
      group('paid', reward2, 'ada'),
      group('payment_failed', null, null),
      ...(['pending', 'expired', 'cancelled', 'released', 'dropped', 'refunded'] as const).map(
        (status) => group(status, reward1, 'ada'),
      ),
    ]);
    expect(totals.backers).toBe(4);
    expect(totals.pledgedCents).toBe(4_000);
    expect(totals.collected).toEqual({ backers: 1, pledgedCents: 1_000 });
    expect(totals.byReward.get(reward1)).toEqual({ backers: 2, pledgedCents: 2_000 });
    expect(totals.byRef.get('ada')).toEqual({ backers: 2, pledgedCents: 2_000 });
    expect(totals.byRef.get(null)).toEqual({ backers: 2, pledgedCents: 2_000 });
  });
});

describe('isPledgeToken', () => {
  it.each([
    ['a'.repeat(43), true],
    ['A-_9'.repeat(10) + 'abc', true],
    ['a'.repeat(42), false],
    ['a'.repeat(44), false],
    ['a'.repeat(42) + '=', false],
  ])('%s: %s', (value, expected) => {
    expect(isPledgeToken(value)).toBe(expected);
  });
});
