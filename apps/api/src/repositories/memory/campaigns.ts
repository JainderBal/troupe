import type { Campaign, Reward } from '../../domain/campaigns.js';
import { settleDue as dueToSettle } from '../../domain/collection.js';
import type { Project } from '../../domain/projects.js';
import type { CampaignRepository } from '../campaigns.js';
import { type UnitOfWork, UnitOfWorkRequiredError } from '../unit-of-work.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

/** Campaigns in the memory store, each with its rewards. */
export class MemoryCampaignRepository implements CampaignRepository {
  readonly #rows: MemoryTable<Campaign>;
  readonly #projects: MemoryTable<Project>;
  readonly #uow: UnitOfWork;

  constructor(store: MemoryStore, uow: UnitOfWork) {
    this.#rows = new MemoryTable(store, 'campaigns');
    this.#projects = new MemoryTable(store, 'projects');
    this.#uow = uow;
  }

  byProject(projectId: string): Promise<Campaign | null> {
    return Promise.resolve(this.#rows.all().find((row) => row.projectId === projectId) ?? null);
  }

  get(campaignId: string): Promise<Campaign | null> {
    return Promise.resolve(this.#rows.get(campaignId));
  }

  closeDue(at: Date, limit: number): Promise<string[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter((row) => row.status === 'live' && row.deadline.getTime() <= at.getTime())
        .sort((a, b) => a.deadline.getTime() - b.deadline.getTime() || compare(a.id, b.id))
        .slice(0, limit)
        .map(({ id }) => id),
    );
  }

  settleDue(at: Date, limit: number): Promise<string[]> {
    const due = this.#rows
      .all()
      .flatMap((row) =>
        dueToSettle(row, at) ? [{ id: row.id, until: row.collectUntil!.getTime() }] : [],
      );
    return Promise.resolve(
      due
        .sort((a, b) => a.until - b.until || compare(a.id, b.id))
        .slice(0, limit)
        .map(({ id }) => id),
    );
  }

  fundedActiveProjects(after: string | null, limit: number): Promise<string[]> {
    const active = new Set(
      this.#projects
        .all()
        .filter((project) => project.status === 'active')
        .map(({ id }) => id),
    );
    return Promise.resolve(
      this.#rows
        .all()
        .filter(
          (row) =>
            row.status === 'funded' &&
            active.has(row.projectId) &&
            (after === null || row.projectId > after),
        )
        .map(({ projectId }) => projectId)
        .sort(compare)
        .slice(0, limit),
    );
  }

  insert(campaign: Campaign): Promise<void> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('CampaignRepository.insert'));
    }
    // Like the table's unique index: one campaign per project.
    if (this.#rows.all().some((row) => row.projectId === campaign.projectId)) {
      return Promise.reject(new Error(`Project ${campaign.projectId} has a campaign already.`));
    }
    this.#rows.insert(campaign);
    return Promise.resolve();
  }

  update(campaign: Campaign): Promise<void> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('CampaignRepository.update'));
    }
    const stored = this.#rows.get(campaign.id);
    if (stored === null) return Promise.reject(new Error(`Campaign ${campaign.id} is not stored.`));
    this.#rows.update({ ...campaign, rewards: stored.rewards });
    return Promise.resolve();
  }

  replaceRewards(campaignId: string, rewards: readonly Reward[]): Promise<void> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('CampaignRepository.replaceRewards'));
    }
    const stored = this.#rows.get(campaignId);
    if (stored === null) return Promise.reject(new Error(`Campaign ${campaignId} is not stored.`));
    this.#rows.update({ ...stored, rewards: [...rewards] });
    return Promise.resolve();
  }
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
