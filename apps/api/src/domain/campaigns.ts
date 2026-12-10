import { normalizeEmailAddress } from './email.js';
import { type FieldError, InvalidState, NotFound, Validation } from './errors.js';
import { isUuid } from './ids.js';
import { type Currency, formatMoney } from './money.js';
import type { ProjectStatus } from './projects.js';
import {
  DEFAULT_SOURCE_KEY,
  lockBreaks,
  type RevenueSource,
  type Terms,
  type TermsLock,
} from './terms.js';
import { cleanLine, cleanText, textLength } from './text.js';

/**
 * All-or-nothing backing (#97). A project has at most one campaign: owners draft its goal,
 * deadline and rewards, and launch it once the team has agreed a revenue source paid through
 * Troupe (#95). Fans then pledge: Stripe's Checkout saves their card, and nothing is charged
 * unless the goal is reached by the deadline (#98).
 *
 * At the deadline, a campaign whose pledges fall short of its goal has `failed`, and every card
 * is let go. Otherwise it is `collecting` while Troupe charges each pledge, and `funded` once
 * what it collected reaches the goal. If that never happens within the week backers have to pay
 * a failed charge, it has `failed` after all, and what was paid is refunded. Owners can cancel a
 * live campaign (`cancelled`).
 */
export const CAMPAIGN_STATUSES = [
  'draft',
  'live',
  'collecting',
  'funded',
  'failed',
  'cancelled',
] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

/** A goal is from 1 to 1,000,000 units of the currency. */
export const MIN_GOAL_CENTS = 100;
export const MAX_GOAL_CENTS = 100_000_000;
/** A pledge, and a reward's minimum, is from 1 to 10,000 units of the currency. */
export const MIN_PLEDGE_CENTS = 100;
export const MAX_PLEDGE_CENTS = 1_000_000;
export const MAX_REWARDS = 10;
export const MAX_REWARD_TITLE_LENGTH = 80;
export const MAX_REWARD_DESCRIPTION_LENGTH = 1_000;
/** A reward with a limit takes from 1 to 100,000 pledges. */
export const MAX_REWARD_LIMIT = 100_000;

const DAY_MS = 24 * 60 * 60_000;
/** A campaign runs from 1 to 60 days after its launch. */
export const MIN_CAMPAIGN_MS = DAY_MS;
export const MAX_CAMPAIGN_MS = 60 * DAY_MS;
/**
 * How long a pledge's Checkout stays open: well over the 30 minutes Stripe asks for at least, so
 * that neither clocks nor the call's own time take it under.
 */
export const PLEDGE_CHECKOUT_MS = 60 * 60_000;
/** New pledges stop this long before the deadline, so that every Checkout ends by it. */
export const PLEDGES_CLOSE_BEFORE_MS = PLEDGE_CHECKOUT_MS;
/**
 * How long after its Checkout expired a pending pledge still holds its reward. Stripe's word on
 * how a Checkout ended can come late, and until it comes the card may have been saved.
 */
export const PLEDGE_HOLD_GRACE_MS = 60 * 60_000;

export interface Reward {
  readonly id: string;
  readonly title: string;
  readonly description: string | null;
  /** The least a pledge for it can be, in cents of the campaign's currency. */
  readonly minimumCents: number;
  /** How many pledges it takes at most; null for as many as come. */
  readonly limit: number | null;
}

export interface Campaign {
  readonly id: string;
  readonly projectId: string;
  readonly status: CampaignStatus;
  /** What it must raise by the deadline, in cents of its currency. */
  readonly goalCents: number;
  readonly deadline: Date;
  /**
   * The revenue source (#95) its pledges count under, one paid through Troupe. Owners name it, or
   * leave it null for the agreement's only one, which launching fills in.
   */
  readonly sourceKey: string | null;
  /** The agreement's currency, fixed at launch; null while a draft. */
  readonly currency: Currency | null;
  readonly launchedAt: Date | null;
  readonly launchedBy: string | null;
  /**
   * Until when backers whose charge failed can still pay (#98): a week after the deadline, set
   * when collecting begins; null before.
   */
  readonly collectUntil: Date | null;
  /** When it was funded, failed or cancelled; null while it can still be any of them. */
  readonly endedAt: Date | null;
  /**
   * Who cancelled it: an owner while it was live, or the member whose approval cancelled its
   * project (#99). Null for any other ending, the 90-day rule's included.
   */
  readonly endedBy: string | null;
  /**
   * When it settled: once the week to pay was over, unpaid pledges dropped; or, once its project
   * was cancelled (#99), every pledge let go or queued for its refund. A campaign cancelled with
   * its project is unsettled again until then.
   */
  readonly settledAt: Date | null;
  /** In the order backers see them. */
  readonly rewards: readonly Reward[];
  readonly version: number;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface RewardInput {
  /** The id of one of the draft's rewards, to keep it; left out for a new reward. */
  readonly id?: string;
  readonly title: string;
  readonly description?: string | null;
  readonly minimumCents: number;
  readonly limit?: number | null;
}

export interface CampaignInput {
  readonly goalCents: number;
  readonly deadline: Date;
  readonly sourceKey?: string | null;
  /** Every reward, in order: one left out is gone. */
  readonly rewards: readonly RewardInput[];
}

/** A draft's fields, checked. */
export type CampaignDraft = Pick<Campaign, 'goalCents' | 'deadline' | 'sourceKey' | 'rewards'>;

export interface CampaignRules {
  readonly now: Date;
  /** The ids of the draft's rewards, which the input may keep. */
  readonly rewardIds: ReadonlySet<string>;
  /** Makes the id of a new reward. */
  readonly newId: () => string;
}

export function campaignNotFound(): NotFound {
  return new NotFound('campaign_not_found', 'This project has no campaign yet.');
}

/** Whole cents from `min` to `max`. */
function centsBetween(value: number, min: number, max: number): boolean {
  return Number.isInteger(value) && value >= min && value <= max;
}

/** Cents as whole units, for messages: `1,000,000`. */
function units(cents: number): string {
  return (cents / 100).toLocaleString('en-US');
}

/**
 * Checks a draft's fields, every rule at once: the goal, a deadline at least a day away (launching
 * checks it again), the source's key, and the rewards.
 *
 * @throws Validation `campaign_invalid`
 */
export function parseCampaign(input: CampaignInput, rules: CampaignRules): CampaignDraft {
  const errors: FieldError[] = [];
  if (!centsBetween(input.goalCents, MIN_GOAL_CENTS, MAX_GOAL_CENTS)) {
    errors.push({
      path: 'goalCents',
      code: 'goal_invalid',
      message: `A goal is from ${units(MIN_GOAL_CENTS)} to ${units(MAX_GOAL_CENTS)} units of the currency, in whole cents.`,
    });
  }
  const deadline = input.deadline.getTime();
  if (Number.isNaN(deadline) || deadline < rules.now.getTime() + MIN_CAMPAIGN_MS) {
    errors.push({
      path: 'deadline',
      code: 'deadline_too_soon',
      message: 'The deadline is at least a day away.',
    });
  }
  const sourceKey = input.sourceKey ?? null;
  if (sourceKey !== null && sourceKey !== DEFAULT_SOURCE_KEY && !isUuid(sourceKey)) {
    errors.push({
      path: 'sourceKey',
      code: 'source_unknown',
      message: 'Name a revenue source of the terms by its key.',
    });
  }
  const rewards = parseRewards(input.rewards, rules, errors);
  if (errors.length > 0) {
    const message =
      errors.length === 1 ? errors[0]!.message : 'Some campaign fields are not valid.';
    throw new Validation('campaign_invalid', message, errors);
  }
  return { goalCents: input.goalCents, deadline: input.deadline, sourceKey, rewards };
}

function parseRewards(
  input: readonly RewardInput[],
  rules: CampaignRules,
  errors: FieldError[],
): Reward[] {
  if (input.length > MAX_REWARDS) {
    errors.push({
      path: 'rewards',
      code: 'too_many_rewards',
      message: `A campaign has at most ${MAX_REWARDS} rewards.`,
    });
    return [];
  }
  const kept = new Set<string>();
  return input.map((reward, index) => {
    const at = `rewards.${index}`;
    if (reward.id !== undefined && !rules.rewardIds.has(reward.id)) {
      errors.push({
        path: `${at}.id`,
        code: 'reward_unknown',
        message: 'That reward is not in the draft.',
      });
    } else if (reward.id !== undefined && kept.has(reward.id)) {
      errors.push({
        path: `${at}.id`,
        code: 'reward_repeated',
        message: 'Each reward is listed once.',
      });
    }
    if (reward.id !== undefined) kept.add(reward.id);

    const title = cleanLine(reward.title);
    if (title.length === 0) {
      errors.push({ path: `${at}.title`, code: 'title_empty', message: 'A reward needs a title.' });
    } else if (textLength(title) > MAX_REWARD_TITLE_LENGTH) {
      errors.push({
        path: `${at}.title`,
        code: 'title_too_long',
        message: `A reward's title has at most ${MAX_REWARD_TITLE_LENGTH} characters.`,
      });
    }
    const description =
      reward.description === undefined || reward.description === null
        ? ''
        : cleanText(reward.description);
    if (textLength(description) > MAX_REWARD_DESCRIPTION_LENGTH) {
      errors.push({
        path: `${at}.description`,
        code: 'description_too_long',
        message: `A reward's description has at most ${MAX_REWARD_DESCRIPTION_LENGTH.toLocaleString('en-US')} characters.`,
      });
    }
    if (!centsBetween(reward.minimumCents, MIN_PLEDGE_CENTS, MAX_PLEDGE_CENTS)) {
      errors.push({
        path: `${at}.minimumCents`,
        code: 'minimum_invalid',
        message: `A reward's minimum is from ${units(MIN_PLEDGE_CENTS)} to ${units(MAX_PLEDGE_CENTS)} units of the currency, in whole cents.`,
      });
    }
    const limit = reward.limit ?? null;
    if (limit !== null && !(Number.isInteger(limit) && limit >= 1 && limit <= MAX_REWARD_LIMIT)) {
      errors.push({
        path: `${at}.limit`,
        code: 'limit_invalid',
        message: `A reward's limit is from 1 to ${MAX_REWARD_LIMIT.toLocaleString('en-US')} backers.`,
      });
    }
    return {
      id: reward.id ?? rules.newId(),
      title,
      description: description.length === 0 ? null : description,
      minimumCents: reward.minimumCents,
      limit,
    };
  });
}

function sameReward(a: Reward, b: Reward): boolean {
  return (
    a.id === b.id &&
    a.title === b.title &&
    a.description === b.description &&
    a.minimumCents === b.minimumCents &&
    a.limit === b.limit
  );
}

/** Whether a draft says what the campaign says already. */
export function sameDraft(campaign: Campaign, draft: CampaignDraft): boolean {
  return (
    campaign.goalCents === draft.goalCents &&
    campaign.deadline.getTime() === draft.deadline.getTime() &&
    campaign.sourceKey === draft.sourceKey &&
    campaign.rewards.length === draft.rewards.length &&
    campaign.rewards.every((reward, index) => sameReward(reward, draft.rewards[index]!))
  );
}

/** What launching reads beside the campaign. */
export interface LaunchContext {
  readonly projectStatus: ProjectStatus;
  /** The agreement in force; null before the team has agreed terms. */
  readonly agreement: Pick<Terms, 'currency' | 'sources' | 'releaseDate'> | null;
  /** The terms proposal still open, if any, which mustn't be able to undo the launch's lock. */
  readonly openTerms: Pick<Terms, 'currency' | 'sources' | 'releaseDate'> | null;
  readonly at: Date;
  readonly actorId: string;
}

/**
 * The campaign, live. From now on its goal, deadline and rewards stay as they are; it takes the
 * agreement's currency, and counts its pledges under the source it names, or under the
 * agreement's only source paid through Troupe when it names none. Its deadline is 1 to 60 days
 * away, and the agreement has a release date (#99): backers back a project to be released, and
 * are refunded if it hasn't shipped 90 days after.
 *
 * @throws InvalidState `campaign_live`, `project_not_active`, `backing_not_agreed`,
 *   `backing_source_unclear`, `release_date_missing`, `deadline_too_soon`, `deadline_too_late`
 *   or `open_terms_conflict`
 */
export function launchCampaign(campaign: Campaign, context: LaunchContext): Campaign {
  if (campaign.status !== 'draft') {
    throw new InvalidState('campaign_live', 'The campaign is live already.');
  }
  if (context.projectStatus !== 'active') {
    throw new InvalidState(
      'project_not_active',
      'A campaign launches once the project is active: start the project first.',
    );
  }
  const { agreement } = context;
  const source = backingSource(agreement, campaign.sourceKey);
  // `backingSource` found a source, so there is an agreement.
  if (agreement!.releaseDate === null) {
    throw new InvalidState(
      'release_date_missing',
      'Backers back a project to be released: agree a release date in the terms first.',
    );
  }
  const remaining = campaign.deadline.getTime() - context.at.getTime();
  if (remaining < MIN_CAMPAIGN_MS) {
    throw new InvalidState(
      'deadline_too_soon',
      'The deadline is less than a day away. Move it later, then launch.',
    );
  }
  if (remaining > MAX_CAMPAIGN_MS) {
    throw new InvalidState(
      'deadline_too_late',
      'A campaign runs for at most 60 days. Move the deadline sooner, then launch.',
    );
  }
  const currency = agreement!.currency;
  const lock: TermsLock = { currency, sourceKey: source.key, releaseDate: true };
  if (context.openTerms !== null && lockBreaks(context.openTerms, lock).length > 0) {
    throw new InvalidState(
      'open_terms_conflict',
      'The terms proposal still open changes the currency or the source backing counts under, ' +
        'or drops the release date. Settle it first, then launch.',
    );
  }
  return {
    ...campaign,
    status: 'live',
    sourceKey: source.key,
    currency,
    launchedAt: context.at,
    launchedBy: context.actorId,
    version: campaign.version + 1,
    updatedAt: context.at,
  };
}

/** The agreement's source paid through Troupe that backing counts under. */
function backingSource(
  agreement: Pick<Terms, 'sources'> | null,
  named: string | null,
): RevenueSource {
  const paid = (agreement?.sources ?? []).filter(({ kind }) => kind === 'through_troupe');
  if (named !== null) {
    const source = paid.find(({ key }) => key === named);
    if (source === undefined) {
      throw new InvalidState(
        'backing_not_agreed',
        'The agreement in force has no source paid through Troupe by that key. Name another, ' +
          'or agree it in the terms first.',
      );
    }
    return source;
  }
  if (paid.length === 0) {
    throw new InvalidState(
      'backing_not_agreed',
      'The agreement in force lists no revenue source paid through Troupe, such as backing. ' +
        'Agree one in the terms first.',
    );
  }
  if (paid.length > 1) {
    throw new InvalidState(
      'backing_source_unclear',
      'The agreement lists several sources paid through Troupe. Name the one backing counts under.',
    );
  }
  return paid[0]!;
}

/**
 * What a launched campaign holds the terms to (#40): its currency and its source, and while it
 * holds backers' money or may yet, a release date (#99).
 */
export function campaignLock(campaign: Campaign | null): TermsLock | null {
  if (campaign === null || campaign.currency === null || campaign.sourceKey === null) return null;
  return {
    currency: campaign.currency,
    sourceKey: campaign.sourceKey,
    releaseDate: ['live', 'collecting', 'funded'].includes(campaign.status),
  };
}

export const PLEDGE_STATUSES = [
  'pending',
  'active',
  'expired',
  'cancelled',
  'released',
  'charging',
  'paid',
  'payment_failed',
  'dropped',
  'refunded',
] as const;
export type PledgeStatus = (typeof PLEDGE_STATUSES)[number];

/**
 * Pledges that were never charged, whose email Troupe forgets once their campaign is over (#58).
 */
export const UNCHARGED_PLEDGE_STATUSES = [
  'expired',
  'cancelled',
  'released',
  'dropped',
] as const satisfies readonly PledgeStatus[];

/** How long after its campaign ended a pledge never charged keeps its email (#58). */
export const UNCHARGED_PLEDGE_EMAIL_RETENTION_MS = 30 * 24 * 60 * 60_000;

/**
 * A backer's pledge. It is `pending` while its Checkout is open, `active` once Stripe saved the
 * card, `expired` when the Checkout ended without one, and `cancelled` when the backer took it
 * back. When its campaign fails at the deadline or is cancelled, it is `released`: never charged,
 * the card let go (#98). Otherwise it is `charging` at the deadline, then `paid` or
 * `payment_failed`; a failed one the backer doesn't pay within the week is `dropped`, and a paid
 * one is `refunded` if the campaign fails after all. Troupe keeps Stripe's ids, never the card.
 */
export interface Pledge {
  readonly id: string;
  readonly campaignId: string;
  readonly rewardId: string | null;
  readonly amountCents: number;
  /**
   * Trimmed and in lowercase. Only owners see it, on the money page (#41). Null once forgotten:
   * 30 days after its campaign ended if it was never charged, or when the backer asked (#58).
   */
  readonly email: string | null;
  /** The ref code (#52) of the member whose link brought the backer; null for none. */
  readonly refCode: string | null;
  readonly status: PledgeStatus;
  readonly stripeCustomerId: string;
  readonly checkoutSessionId: string;
  /** When its Checkout stops taking the card. */
  readonly checkoutExpiresAt: Date;
  /** Once Checkout saved the card: its SetupIntent, and the card (`pm_…`) to charge. */
  readonly setupIntentId: string | null;
  readonly paymentMethodId: string | null;
  /** The SHA-256 of the backer's link (ADR 0011), from when the pledge became active. */
  readonly linkTokenHash: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly activatedAt: Date | null;
  readonly cancelledAt: Date | null;
  /**
   * The payment that charges it (#98), made before it is confirmed so that it charges at most
   * once; after a failed charge, the payment the backer made through Checkout. Null before.
   */
  readonly paymentIntentId: string | null;
  readonly paidAt: Date | null;
  /** Stripe's code for why its charge failed, such as `card_declined`; null otherwise. */
  readonly chargeFailure: string | null;
  /** The Checkout the backer pays a failed charge through, while one may be open. */
  readonly payCheckoutSessionId: string | null;
  readonly payCheckoutExpiresAt: Date | null;
  /** How many Checkouts the backer has opened to pay. */
  readonly payAttempts: number;
  /** Stripe's refund, `re_…`, and what it gave back, once refunded. */
  readonly refundId: string | null;
  readonly refundedCents: number | null;
  /** When it was released, dropped or refunded. */
  readonly endedAt: Date | null;
}

/**
 * What happens to a pledge: its Checkout saves the card or expires, the backer cancels it, its
 * campaign lets it go, Troupe charges it and the charge succeeds or fails, the backer doesn't pay
 * in time, or Troupe refunds it.
 */
export type PledgeChange =
  'complete' | 'expire' | 'cancel' | 'release' | 'charge' | 'succeed' | 'fail' | 'drop' | 'refund';

const PLEDGE_TRANSITIONS: Readonly<
  Record<PledgeStatus, Readonly<Partial<Record<PledgeChange, PledgeStatus>>>>
> = {
  // A Checkout that saves a card after its campaign has ended lets the card go at once.
  pending: { complete: 'active', expire: 'expired', release: 'released' },
  active: { cancel: 'cancelled', release: 'released', charge: 'charging' },
  expired: {},
  cancelled: {},
  released: {},
  // A payment never confirmed is let go when its project is cancelled (#99).
  charging: { succeed: 'paid', fail: 'payment_failed', release: 'released' },
  paid: { refund: 'refunded' },
  // The backer pays through Checkout after all, or the week ends.
  payment_failed: { succeed: 'paid', drop: 'dropped' },
  dropped: {},
  refunded: {},
};

/** Pledges that still stand: active, or charged at the deadline and not given up on. */
export const STANDING_STATUSES: readonly PledgeStatus[] = [
  'active',
  'charging',
  'paid',
  'payment_failed',
];

export function isStanding(status: PledgeStatus): boolean {
  return STANDING_STATUSES.includes(status);
}

/** Where a change takes a pledge; null when it can't happen to a pledge where this one is. */
export function pledgeTransition(status: PledgeStatus, change: PledgeChange): PledgeStatus | null {
  return PLEDGE_TRANSITIONS[status][change] ?? null;
}

export function pledgeNotFound(): NotFound {
  return new NotFound('pledge_not_found', 'Pledge not found. Open the link in your email again.');
}

export interface PledgeInput {
  readonly email: string;
  readonly amountCents: number;
  readonly rewardId?: string | null;
}

export interface CheckedPledge {
  /** Trimmed and in lowercase. */
  readonly email: string;
  readonly amountCents: number;
  readonly reward: Reward | null;
}

/**
 * Checks a pledge's fields against the campaign, every rule at once: an email address, from 1 to
 * 10,000 units of the currency, and at least its reward's minimum.
 *
 * @throws Validation `pledge_invalid`
 */
export function checkPledge(campaign: Campaign, input: PledgeInput): CheckedPledge {
  const errors: FieldError[] = [];
  let email = '';
  try {
    email = normalizeEmailAddress(input.email);
  } catch (error) {
    if (!(error instanceof Validation)) throw error;
    errors.push({
      path: 'email',
      code: 'email_invalid',
      message: 'Enter an email address such as ada@example.com.',
    });
  }
  const amountValid = centsBetween(input.amountCents, MIN_PLEDGE_CENTS, MAX_PLEDGE_CENTS);
  if (!amountValid) {
    errors.push({
      path: 'amountCents',
      code: 'amount_invalid',
      message: `A pledge is from ${units(MIN_PLEDGE_CENTS)} to ${units(MAX_PLEDGE_CENTS)} units of the currency, in whole cents.`,
    });
  }
  const rewardId = input.rewardId ?? null;
  const reward =
    rewardId === null ? null : (campaign.rewards.find(({ id }) => id === rewardId) ?? null);
  if (rewardId !== null && reward === null) {
    errors.push({
      path: 'rewardId',
      code: 'reward_unknown',
      message: 'That reward is not in this campaign.',
    });
  } else if (reward !== null && amountValid && input.amountCents < reward.minimumCents) {
    const minimum =
      campaign.currency === null
        ? `${units(reward.minimumCents)} units`
        : formatMoney(reward.minimumCents, campaign.currency);
    errors.push({
      path: 'amountCents',
      code: 'amount_below_reward',
      message: `This reward takes a pledge of at least ${minimum}.`,
    });
  }
  if (errors.length > 0) {
    const message = errors.length === 1 ? errors[0]!.message : 'Some pledge fields are not valid.';
    throw new Validation('pledge_invalid', message, errors);
  }
  return { email, amountCents: input.amountCents, reward };
}

/** When a live campaign stops taking new pledges: an hour before its deadline. */
export function pledgesCloseAt(campaign: Pick<Campaign, 'deadline'>): Date {
  return new Date(campaign.deadline.getTime() - PLEDGES_CLOSE_BEFORE_MS);
}

/**
 * Whether a backer can open a pledge at `at`, in a project with this campaign, or none.
 *
 * @throws InvalidState `campaign_not_live` or `pledges_closed`
 */
export function assertTakingPledges(
  campaign: Campaign | null,
  at: Date,
): asserts campaign is Campaign {
  if (campaign?.status !== 'live') {
    throw new InvalidState('campaign_not_live', 'This project is not taking pledges.');
  }
  if (at.getTime() > pledgesCloseAt(campaign).getTime()) {
    throw new InvalidState('pledges_closed', 'Pledging has closed.');
  }
}

/** Whether a pledge holds its reward at `at`: one that stands, or one whose Checkout may still. */
export function holdsReward(
  pledge: Pick<Pledge, 'status' | 'checkoutExpiresAt'>,
  at: Date,
): boolean {
  if (isStanding(pledge.status)) return true;
  return (
    pledge.status === 'pending' &&
    pledge.checkoutExpiresAt.getTime() + PLEDGE_HOLD_GRACE_MS > at.getTime()
  );
}

/** What's left of a reward's limit while `held` pledges hold it; null for one without a limit. */
export function rewardLeft(reward: Pick<Reward, 'limit'>, held: number): number | null {
  return reward.limit === null ? null : Math.max(0, reward.limit - held);
}

/**
 * Whether the reward has room for one more pledge.
 *
 * @throws InvalidState `reward_gone`
 */
export function assertRewardLeft(reward: Reward, held: number): void {
  if (rewardLeft(reward, held) === 0) {
    throw new InvalidState('reward_gone', `"${reward.title}" has gone: choose another reward.`);
  }
}

/** Whether a backer can still cancel the pledge: an active one, until the deadline. */
export function cancellable(
  pledge: Pick<Pledge, 'status'>,
  campaign: Pick<Campaign, 'status' | 'deadline'>,
  at: Date,
): boolean {
  return (
    pledge.status === 'active' &&
    campaign.status === 'live' &&
    at.getTime() < campaign.deadline.getTime()
  );
}

/** What some of a campaign's pledges add up to. */
export interface PledgeTally {
  readonly backers: number;
  readonly pledgedCents: number;
}

/** What a campaign's standing pledges add up to (`STANDING_STATUSES`). */
export interface PledgeTotals extends PledgeTally {
  /** The paid ones (#98): what was collected. */
  readonly collected: PledgeTally;
  /** By reward id; a reward nobody chose isn't there. */
  readonly byReward: ReadonlyMap<string, PledgeTally>;
  /** By the ref code that brought them, null for none; a code that brought nobody isn't there. */
  readonly byRef: ReadonlyMap<string | null, PledgeTally>;
}

/** Some of a campaign's pledges: those in one status, for one reward, that one ref code brought. */
export interface PledgeGroup extends PledgeTally {
  readonly status: PledgeStatus;
  readonly rewardId: string | null;
  readonly refCode: string | null;
}

/**
 * What groups of pledges add up to: the standing ones all together, per reward and per ref code,
 * and the paid ones. Groups that don't stand count for nothing.
 */
export function totalsOf(groups: readonly PledgeGroup[]): PledgeTotals {
  const byReward = new Map<string, PledgeTally>();
  const byRef = new Map<string | null, PledgeTally>();
  const add = <K>(tallies: Map<K, PledgeTally>, key: K, group: PledgeTally) => {
    const sum = tallies.get(key) ?? { backers: 0, pledgedCents: 0 };
    tallies.set(key, {
      backers: sum.backers + group.backers,
      pledgedCents: sum.pledgedCents + group.pledgedCents,
    });
  };
  let backers = 0;
  let pledgedCents = 0;
  let collected: PledgeTally = { backers: 0, pledgedCents: 0 };
  for (const group of groups) {
    if (!isStanding(group.status)) continue;
    backers += group.backers;
    pledgedCents += group.pledgedCents;
    if (group.rewardId !== null) add(byReward, group.rewardId, group);
    add(byRef, group.refCode, group);
    if (group.status === 'paid') {
      collected = {
        backers: collected.backers + group.backers,
        pledgedCents: collected.pledgedCents + group.pledgedCents,
      };
    }
  }
  return { backers, pledgedCents, collected, byReward, byRef };
}

/** A reward on the project page: what anyone with its link reads. */
export interface PageReward {
  readonly id: string;
  readonly title: string;
  readonly description: string | null;
  readonly minimumCents: number;
  readonly limit: number | null;
  /** What's left of the limit; null for a reward without one. */
  readonly left: number | null;
}

/** A launched campaign on the project page (#92): its goal and progress, and its rewards. */
export interface PageCampaign {
  readonly status: CampaignStatus;
  readonly goalCents: number;
  readonly currency: Currency;
  readonly pledgedCents: number;
  readonly backers: number;
  /** What paid pledges brought in, once charging began (#98). */
  readonly collectedCents: number;
  readonly deadline: Date;
  /** When new pledges stop. */
  readonly pledgesCloseAt: Date;
  readonly rewards: readonly PageReward[];
}

/**
 * A campaign as the project page shows it; null for a draft, which nobody outside the project
 * sees.
 *
 * @param held how many pledges hold each reward, by its id
 */
export function pageCampaign(
  campaign: Campaign,
  totals: Pick<PledgeTotals, 'backers' | 'pledgedCents' | 'collected'>,
  held: ReadonlyMap<string, number>,
): PageCampaign | null {
  if (campaign.status === 'draft' || campaign.currency === null) return null;
  return {
    status: campaign.status,
    goalCents: campaign.goalCents,
    currency: campaign.currency,
    pledgedCents: totals.pledgedCents,
    backers: totals.backers,
    collectedCents: totals.collected.pledgedCents,
    deadline: campaign.deadline,
    pledgesCloseAt: pledgesCloseAt(campaign),
    rewards: campaign.rewards.map((reward) => ({
      ...reward,
      left: rewardLeft(reward, held.get(reward.id) ?? 0),
    })),
  };
}

/** What a backer's link carries (`newSecretToken`): 43 base64url characters, 256 bits. */
const PLEDGE_TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** Whether `value` could be a pledge link's token. Anything else is refused before any lookup. */
export function isPledgeToken(value: string): boolean {
  return PLEDGE_TOKEN.test(value);
}
