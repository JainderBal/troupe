import {
  type Campaign,
  type CampaignInput,
  campaignNotFound,
  launchCampaign,
  parseCampaign,
  type PledgeTally,
  type PledgeTotals,
  sameDraft,
} from '../domain/campaigns.js';
import { cancelledCampaign } from '../domain/collection.js';
import { Conflict, InvalidState } from '../domain/errors.js';
import type { Currency } from '../domain/money.js';
import type { Actor } from '../domain/users.js';
import { assertVersion, FIRST_VERSION, nextVersion } from '../domain/versioning.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { Logger } from '../ports/logger.js';
import type { Payments } from '../ports/payments.js';
import type { AgreementRepository } from '../repositories/agreements.js';
import type { CampaignRepository } from '../repositories/campaigns.js';
import type { PledgeRepository } from '../repositories/pledges.js';
import type { MembershipRepository } from '../repositories/projects.js';
import type { TermsRepository } from '../repositories/terms.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { Authz } from './authz.js';
import type { CollectionService } from './collection.js';
import type { EventRecorder } from './events.js';

export interface CampaignServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly authz: Authz;
  readonly campaigns: CampaignRepository;
  readonly pledges: PledgeRepository;
  readonly memberships: MembershipRepository;
  /** The agreement in force, whose currency and source a launch takes (#95). */
  readonly agreements: AgreementRepository;
  /** The terms proposal still open, which a launch mustn't leave able to undo its lock. */
  readonly terms: TermsRepository;
  /** Null without a Stripe key: then no campaign launches, as nobody could pledge. */
  readonly payments: Payments | null;
  /** Releases a cancelled campaign's pledges (#98). */
  readonly collection: Pick<CollectionService, 'releaseActive'>;
  readonly events: EventRecorder;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  readonly logger: Logger;
}

/** The pledges one referral code brought (#52). */
export interface Referral extends PledgeTally {
  /** Null for the pledges that came without a member's code. */
  readonly refCode: string | null;
  /** The member who holds the code now; null for none, or for a member who has left. */
  readonly userId: string | null;
}

/** A campaign as the people in its project read it: with its totals, and who brought them. */
export interface CampaignView {
  readonly campaign: Campaign;
  /**
   * What pledges are in: the campaign's once it is live; while a draft, the agreement in force's,
   * or null without one.
   */
  readonly currency: Currency | null;
  /**
   * What its standing pledges add up to, all of them, per reward and per ref code, and what its
   * paid ones collected (#98).
   */
  readonly totals: PledgeTotals;
  /** How many pledges hold each reward now (`holdsReward`), by its id. */
  readonly held: ReadonlyMap<string, number>;
  /** What each member's link brought, most money first, then by code; pledges without one last. */
  readonly referrals: readonly Referral[];
}

function byMoneyThenCode(a: Referral, b: Referral): number {
  if (a.pledgedCents !== b.pledgedCents) return b.pledgedCents - a.pledgedCents;
  if (a.refCode === b.refCode) return 0;
  if (a.refCode === null) return 1;
  if (b.refCode === null) return -1;
  return a.refCode < b.refCode ? -1 : 1;
}

/** A campaign as saved, and whether saving it made it. */
export interface SavedCampaign {
  readonly view: CampaignView;
  readonly created: boolean;
}

/**
 * All-or-nothing backing (#97), as the project sees it: owners draft the campaign's goal,
 * deadline and rewards, and launch it; everyone who works in the project reads its totals and
 * what each member's link brought. Backers' emails stay out of it.
 */
export class CampaignService {
  readonly #deps: CampaignServiceDeps;

  constructor(deps: CampaignServiceDeps) {
    this.#deps = deps;
  }

  /**
   * The project's campaign, with its totals.
   *
   * @throws NotFound `project_not_found`, or `campaign_not_found` while it has none
   * @throws Forbidden `not_allowed` for someone still joining the project
   */
  async get(actor: Actor, projectId: string): Promise<CampaignView> {
    await this.#deps.authz.require(actor, projectId, 'campaign.read');
    const campaign = await this.#deps.campaigns.byProject(projectId);
    if (campaign === null) throw campaignNotFound();
    return this.#view(campaign);
  }

  /**
   * Makes the project's campaign, a draft, when `expectedVersion` is null; otherwise changes the
   * draft, as of that version. Every reward the input leaves out is gone. The same draft again
   * changes nothing.
   *
   * @throws Forbidden `not_allowed` for anyone but an owner, `agent_not_allowed` for an agent
   * @throws Conflict `campaign_exists` for making one the project has already
   * @throws PreconditionFailed `stale_version`
   * @throws NotFound `campaign_not_found` for a version of a campaign the project hasn't got
   * @throws InvalidState `campaign_live` once it has launched
   * @throws Validation `campaign_invalid`
   * @throws Conflict `project_done`
   */
  async save(
    actor: Actor,
    projectId: string,
    input: CampaignInput,
    expectedVersion: number | null,
  ): Promise<SavedCampaign> {
    const { unitOfWork, authz, campaigns, ids, clock, logger } = this.#deps;
    const { campaign, created, changed } = await unitOfWork.run(async () => {
      await authz.require(actor, projectId, 'campaign.edit', { forUpdate: true });
      const current = await campaigns.byProject(projectId, { forUpdate: true });
      if (expectedVersion === null && current !== null) {
        throw new Conflict(
          'campaign_exists',
          'This project has a campaign already: load it, and change it as of its version.',
        );
      }
      if (expectedVersion !== null) {
        if (current === null) throw campaignNotFound();
        assertVersion(current.version, expectedVersion, 'campaign');
        if (current.status !== 'draft') {
          throw new InvalidState(
            'campaign_live',
            'The campaign is live: its goal, deadline and rewards stay as they are.',
          );
        }
      }
      const now = clock.now();
      const draft = parseCampaign(input, {
        now,
        rewardIds: new Set(current?.rewards.map(({ id }) => id) ?? []),
        newId: () => ids.next(),
      });
      if (current === null) {
        const made: Campaign = {
          id: ids.next(),
          projectId,
          status: 'draft',
          ...draft,
          currency: null,
          launchedAt: null,
          launchedBy: null,
          collectUntil: null,
          endedAt: null,
          endedBy: null,
          settledAt: null,
          version: FIRST_VERSION,
          createdBy: actor.userId,
          createdAt: now,
          updatedAt: now,
        };
        await campaigns.insert(made);
        await this.#record('campaign.created', actor, made);
        return { campaign: made, created: true, changed: true };
      }
      if (sameDraft(current, draft)) return { campaign: current, created: false, changed: false };
      const next: Campaign = {
        ...current,
        ...draft,
        version: nextVersion(current.version),
        updatedAt: now,
      };
      await campaigns.update(next);
      await campaigns.replaceRewards(next.id, next.rewards);
      await this.#record('campaign.updated', actor, next);
      return { campaign: next, created: false, changed: true };
    });
    if (changed) {
      logger.info(
        { projectId, campaignId: campaign.id, version: campaign.version },
        created ? 'campaign created' : 'campaign updated',
      );
    }
    return { view: await this.#view(campaign), created };
  }

  /**
   * Launches the campaign, as of `expectedVersion`: from then on, backers can pledge, and its
   * goal, deadline and rewards stay as they are.
   *
   * @throws Forbidden `not_allowed` for anyone but an owner, `agent_not_allowed` for an agent
   * @throws NotFound `campaign_not_found`
   * @throws PreconditionFailed `stale_version`
   * @throws InvalidState `stripe_off` without a Stripe key, and the refusals of `launchCampaign`
   * @throws Conflict `project_done`
   */
  async launch(actor: Actor, projectId: string, expectedVersion: number): Promise<CampaignView> {
    const { unitOfWork, authz, campaigns, agreements, terms, payments, clock, logger } = this.#deps;
    const campaign = await unitOfWork.run(async () => {
      const { project } = await authz.require(actor, projectId, 'campaign.launch', {
        forUpdate: true,
      });
      const current = await campaigns.byProject(projectId, { forUpdate: true });
      if (current === null) throw campaignNotFound();
      assertVersion(current.version, expectedVersion, 'campaign');
      if (payments === null) {
        throw new InvalidState(
          'stripe_off',
          'Payments are off: STRIPE_SECRET_KEY is not set, so nobody could pledge.',
        );
      }
      const [agreement, openTerms] = await Promise.all([
        agreements.current(projectId),
        terms.getOpen(projectId),
      ]);
      const live = launchCampaign(current, {
        projectStatus: project.status,
        agreement,
        openTerms,
        at: clock.now(),
        actorId: actor.userId,
      });
      await campaigns.update(live);
      await this.#record('campaign.launched', actor, live);
      return live;
    });
    logger.info({ projectId, campaignId: campaign.id }, 'campaign launched');
    return this.#view(campaign);
  }

  /**
   * Cancels the live campaign before its deadline, as of `expectedVersion` (#98): nothing is
   * charged, and every active pledge is released, its card taken off and its backer told. A pledge
   * whose Checkout is still open is released once Stripe says it saved a card.
   *
   * @throws Forbidden `not_allowed` for anyone but an owner, `agent_not_allowed` for an agent
   * @throws NotFound `campaign_not_found`
   * @throws PreconditionFailed `stale_version`
   * @throws InvalidState `campaign_not_live`, also once its deadline has come
   * @throws Conflict `project_done`
   */
  async cancel(actor: Actor, projectId: string, expectedVersion: number): Promise<CampaignView> {
    const { unitOfWork, authz, campaigns, collection, clock, logger } = this.#deps;
    const { campaign, released } = await unitOfWork.run(async () => {
      await authz.require(actor, projectId, 'campaign.cancel', { forUpdate: true });
      const current = await campaigns.byProject(projectId, { forUpdate: true });
      if (current === null) throw campaignNotFound();
      assertVersion(current.version, expectedVersion, 'campaign');
      const at = clock.now();
      const cancelled = cancelledCampaign(current, actor.userId, at);
      await campaigns.update(cancelled);
      const count = await collection.releaseActive(cancelled, 'cancelled', at);
      await this.#record('campaign.cancelled', actor, cancelled);
      return { campaign: cancelled, released: count };
    });
    logger.info({ projectId, campaignId: campaign.id, released }, 'campaign cancelled');
    return this.#view(campaign);
  }

  async #record(
    type: 'campaign.created' | 'campaign.updated' | 'campaign.launched' | 'campaign.cancelled',
    actor: Actor,
    campaign: Campaign,
  ): Promise<void> {
    await this.#deps.events.record({
      type,
      projectId: campaign.projectId,
      actor,
      audience: { kind: 'members' },
      payload: {
        campaignId: campaign.id,
        version: campaign.version,
        ...(type === 'campaign.launched'
          ? {
              goalCents: campaign.goalCents,
              currency: campaign.currency,
              deadline: campaign.deadline.toISOString(),
            }
          : {}),
      },
    });
  }

  async #view(campaign: Campaign): Promise<CampaignView> {
    const { pledges, memberships, agreements, clock } = this.#deps;
    const [totals, held, members, agreement] = await Promise.all([
      pledges.totals(campaign.id),
      pledges.held(campaign.id, clock.now()),
      memberships.list(campaign.projectId),
      campaign.currency === null ? agreements.current(campaign.projectId) : null,
    ]);
    const referrers = new Map(members.map(({ membership, user }) => [membership.refCode, user.id]));
    return {
      campaign,
      currency: campaign.currency ?? agreement?.currency ?? null,
      totals,
      held,
      referrals: [...totals.byRef]
        .map(([refCode, tally]) => ({
          refCode,
          userId: refCode === null ? null : (referrers.get(refCode) ?? null),
          ...tally,
        }))
        .sort(byMoneyThenCode),
    };
  }
}
