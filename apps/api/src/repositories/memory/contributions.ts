import type { Contribution } from '../../domain/contributions.js';
import type { Cost } from '../../domain/costs.js';
import type { TimePosition } from '../../domain/pagination.js';
import {
  type ContributionQuery,
  type ContributionRepository,
  newestContributionsFirst,
  oldestContributionsFirst,
} from '../contributions.js';
import { type UnitOfWork, UnitOfWorkRequiredError } from '../unit-of-work.js';
import { COSTS } from './costs.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

export const CONTRIBUTIONS = 'cost_contributions';

function olderThan(contribution: Contribution, position: TimePosition): boolean {
  const time = contribution.createdAt.getTime() - position.createdAt.getTime();
  return time < 0 || (time === 0 && contribution.id < position.id);
}

/** Contributions to costs (#43) in the memory store. */
export class MemoryContributionRepository implements ContributionRepository {
  readonly #rows: MemoryTable<Contribution>;
  readonly #costs: MemoryTable<Cost>;
  readonly #uow: UnitOfWork;

  constructor(store: MemoryStore, uow: UnitOfWork) {
    this.#rows = new MemoryTable(store, CONTRIBUTIONS);
    this.#costs = new MemoryTable(store, COSTS);
    this.#uow = uow;
  }

  insert(contribution: Contribution): Promise<void> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('ContributionRepository.insert'));
    }
    const taken = this.#rows
      .all()
      .some(
        ({ costId, userId }) => costId === contribution.costId && userId === contribution.userId,
      );
    if (taken) {
      return Promise.reject(
        new Error(`Contribution of ${contribution.userId} to ${contribution.costId} exists.`),
      );
    }
    this.#rows.insert(contribution);
    return Promise.resolve();
  }

  update(contribution: Contribution): Promise<void> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('ContributionRepository.update'));
    }
    if (!this.#rows.update(contribution)) {
      return Promise.reject(new Error(`Contribution ${contribution.id} is not stored.`));
    }
    return Promise.resolve();
  }

  get(id: string): Promise<Contribution | null> {
    return Promise.resolve(this.#rows.get(id));
  }

  ofCost(costId: string): Promise<Contribution[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter((row) => row.costId === costId)
        .sort(oldestContributionsFirst),
    );
  }

  ofUser(userId: string, query: ContributionQuery): Promise<Contribution[]> {
    const { status, before, limit } = query;
    return Promise.resolve(
      this.#rows
        .all()
        .filter(
          (row) =>
            row.userId === userId &&
            (status === null || row.status === status) &&
            (before === null || olderThan(row, before)),
        )
        .sort(newestContributionsFirst)
        .slice(0, limit + 1),
    );
  }

  requested(limit: number): Promise<Contribution[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter(({ status }) => status === 'requested')
        .sort(oldestContributionsFirst)
        .slice(0, limit),
    );
  }

  awaitingRelease(limit: number): Promise<Contribution[]> {
    const released = new Set(
      this.#costs
        .all()
        .filter(({ status }) => status === 'released' || status === 'completed')
        .map(({ id }) => id),
    );
    return Promise.resolve(
      this.#rows
        .all()
        .filter(
          ({ status, releasedAt, costId }) =>
            status === 'paid' && releasedAt === null && released.has(costId),
        )
        .sort(oldestContributionsFirst)
        .slice(0, limit),
    );
  }
}
