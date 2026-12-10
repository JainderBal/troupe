import { and, asc, eq, gt, inArray, isNotNull, isNull, lte, or } from 'drizzle-orm';
import type { Campaign, Reward } from '../../domain/campaigns.js';
import type { CampaignRepository } from '../../repositories/campaigns.js';
import { campaignRewards, campaigns } from './schema/campaigns.js';
import { projects } from './schema/projects.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

type CampaignRow = typeof campaigns.$inferSelect;
type RewardRow = typeof campaignRewards.$inferSelect;

function toReward(row: RewardRow): Reward {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    minimumCents: row.minimumCents,
    limit: row.backerLimit,
  };
}

/** Campaigns and their rewards in Postgres. */
export class PostgresCampaignRepository implements CampaignRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async byProject(
    projectId: string,
    options: { forUpdate?: boolean } = {},
  ): Promise<Campaign | null> {
    const query = this.#uow
      .executor()
      .select()
      .from(campaigns)
      .where(eq(campaigns.projectId, projectId));
    const [row] = options.forUpdate === true ? await query.for('update') : await query;
    return row ? this.#withRewards(row) : null;
  }

  async get(campaignId: string, options: { forUpdate?: boolean } = {}): Promise<Campaign | null> {
    const query = this.#uow.executor().select().from(campaigns).where(eq(campaigns.id, campaignId));
    const [row] = options.forUpdate === true ? await query.for('update') : await query;
    return row ? this.#withRewards(row) : null;
  }

  async closeDue(at: Date, limit: number): Promise<string[]> {
    const rows = await this.#uow
      .executor()
      .select({ id: campaigns.id })
      .from(campaigns)
      .where(and(eq(campaigns.status, 'live'), lte(campaigns.deadline, at)))
      .orderBy(asc(campaigns.deadline), asc(campaigns.id))
      .limit(limit);
    return rows.map(({ id }) => id);
  }

  async settleDue(at: Date, limit: number): Promise<string[]> {
    const rows = await this.#uow
      .executor()
      .select({ id: campaigns.id })
      .from(campaigns)
      .where(
        and(
          isNull(campaigns.settledAt),
          or(
            and(
              inArray(campaigns.status, ['collecting', 'funded']),
              lte(campaigns.collectUntil, at),
            ),
            // Cancelled with its project (#99): settled at once.
            and(eq(campaigns.status, 'cancelled'), isNotNull(campaigns.collectUntil)),
          ),
        ),
      )
      .orderBy(asc(campaigns.collectUntil), asc(campaigns.id))
      .limit(limit);
    return rows.map(({ id }) => id);
  }

  async fundedActiveProjects(after: string | null, limit: number): Promise<string[]> {
    const rows = await this.#uow
      .executor()
      .select({ projectId: campaigns.projectId })
      .from(campaigns)
      .innerJoin(projects, eq(projects.id, campaigns.projectId))
      .where(
        and(
          eq(campaigns.status, 'funded'),
          eq(projects.status, 'active'),
          after === null ? undefined : gt(campaigns.projectId, after),
        ),
      )
      .orderBy(asc(campaigns.projectId))
      .limit(limit);
    return rows.map(({ projectId }) => projectId);
  }

  async #withRewards(row: CampaignRow): Promise<Campaign> {
    const rewards = await this.#uow
      .executor()
      .select()
      .from(campaignRewards)
      .where(eq(campaignRewards.campaignId, row.id))
      .orderBy(asc(campaignRewards.position));
    return { ...row, rewards: rewards.map(toReward) };
  }

  async insert(campaign: Campaign): Promise<void> {
    const { rewards, ...fields } = campaign;
    await this.#uow.transaction('CampaignRepository.insert').insert(campaigns).values(fields);
    await this.#insertRewards(campaign.id, rewards);
  }

  async update(campaign: Campaign): Promise<void> {
    const updated = await this.#uow
      .transaction('CampaignRepository.update')
      .update(campaigns)
      .set({
        status: campaign.status,
        goalCents: campaign.goalCents,
        deadline: campaign.deadline,
        sourceKey: campaign.sourceKey,
        currency: campaign.currency,
        launchedAt: campaign.launchedAt,
        launchedBy: campaign.launchedBy,
        collectUntil: campaign.collectUntil,
        endedAt: campaign.endedAt,
        endedBy: campaign.endedBy,
        settledAt: campaign.settledAt,
        version: campaign.version,
        updatedAt: campaign.updatedAt,
      })
      .where(eq(campaigns.id, campaign.id))
      .returning({ id: campaigns.id });
    if (updated.length !== 1) throw new Error(`Campaign ${campaign.id} is not stored.`);
  }

  async replaceRewards(campaignId: string, rewards: readonly Reward[]): Promise<void> {
    await this.#uow
      .transaction('CampaignRepository.replaceRewards')
      .delete(campaignRewards)
      .where(eq(campaignRewards.campaignId, campaignId));
    await this.#insertRewards(campaignId, rewards);
  }

  async #insertRewards(campaignId: string, rewards: readonly Reward[]): Promise<void> {
    if (rewards.length === 0) return;
    await this.#uow
      .transaction('CampaignRepository.insertRewards')
      .insert(campaignRewards)
      .values(
        rewards.map((reward, position) => ({
          id: reward.id,
          campaignId,
          position,
          title: reward.title,
          description: reward.description,
          minimumCents: reward.minimumCents,
          backerLimit: reward.limit,
        })),
      );
  }
}
