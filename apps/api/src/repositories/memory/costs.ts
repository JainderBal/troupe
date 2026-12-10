import { type Cost, type CostStatus, costLapses, costUnreleased } from '../../domain/costs.js';
import type { TimePosition } from '../../domain/pagination.js';
import { type Backlog, backlogOf } from '../../domain/system-status.js';
import { type CostQuery, type CostRepository, newestCostsFirst } from '../costs.js';
import { type UnitOfWork, UnitOfWorkRequiredError } from '../unit-of-work.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

export const COSTS = 'costs';

function olderThan(cost: Cost, position: TimePosition): boolean {
  const time = cost.createdAt.getTime() - position.createdAt.getTime();
  return time < 0 || (time === 0 && cost.id < position.id);
}

/** Shared costs in the memory store, each with its shares and its version's approvals. */
export class MemoryCostRepository implements CostRepository {
  readonly #rows: MemoryTable<Cost>;
  readonly #uow: UnitOfWork;

  constructor(store: MemoryStore, uow: UnitOfWork) {
    this.#rows = new MemoryTable(store, COSTS);
    this.#uow = uow;
  }

  insert(cost: Cost): Promise<void> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('CostRepository.insert'));
    }
    this.#rows.insert(cost);
    return Promise.resolve();
  }

  update(cost: Cost): Promise<void> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('CostRepository.update'));
    }
    const stored = this.#rows.get(cost.id);
    if (stored === null) return Promise.reject(new Error(`Cost ${cost.id} is not stored.`));
    // Like the approvals table: one each per version, never taken back.
    const kept = stored.version === cost.version ? stored.approvals : [];
    const gained = cost.approvals.filter(
      ({ userId }) => !kept.some((approval) => approval.userId === userId),
    );
    this.#rows.update({ ...cost, approvals: [...kept, ...gained] });
    return Promise.resolve();
  }

  get(projectId: string, costId: string): Promise<Cost | null> {
    const row = this.#rows.get(costId);
    return Promise.resolve(row?.projectId === projectId ? row : null);
  }

  list(projectId: string, query: CostQuery): Promise<Cost[]> {
    const { status, before, limit } = query;
    return Promise.resolve(
      this.#rows
        .all()
        .filter(
          (cost) =>
            cost.projectId === projectId &&
            (status === null || cost.status === status) &&
            (before === null || olderThan(cost, before)),
        )
        .sort(newestCostsFirst)
        .slice(0, limit + 1),
    );
  }

  unreleased(projectId: string): Promise<Cost[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter((cost) => cost.projectId === projectId && costUnreleased(cost))
        .sort((a, b) => newestCostsFirst(b, a)),
    );
  }

  withStatus(status: CostStatus, limit: number): Promise<Cost[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter((cost) => cost.status === status)
        .sort((a, b) => newestCostsFirst(b, a))
        .slice(0, limit),
    );
  }

  pastDeadline(now: Date, limit: number): Promise<Cost[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter((cost) => costLapses(cost, 'deadline_passed') && cost.deadline <= now)
        .sort(
          (a, b) =>
            a.deadline.getTime() - b.deadline.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
        )
        .slice(0, limit),
    );
  }

  repayable(projectId: string): Promise<Cost[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter(
          (cost) =>
            cost.projectId === projectId &&
            (cost.status === 'released' || cost.status === 'completed'),
        )
        .sort((a, b) => newestCostsFirst(b, a)),
    );
  }

  boughtBy(userId: string, status: CostStatus): Promise<Cost[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter((cost) => cost.buyerId === userId && cost.status === status)
        .sort((a, b) => newestCostsFirst(b, a)),
    );
  }

  receiptsOverdue(releasedBefore: Date, limit: number): Promise<Cost[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter(
          (cost) =>
            cost.status === 'released' &&
            cost.receiptRemindedAt === null &&
            cost.releasedAt !== null &&
            cost.releasedAt <= releasedBefore,
        )
        .sort(
          (a, b) =>
            a.releasedAt!.getTime() - b.releasedAt!.getTime() ||
            (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
        )
        .slice(0, limit),
    );
  }

  refunding(): Promise<Backlog> {
    const rows = this.#rows.all().filter((cost) => cost.status === 'refunding');
    return Promise.resolve(backlogOf(rows.map((cost) => cost.updatedAt)));
  }

  countUnfundedBy(by: Date): Promise<number> {
    const rows = this.#rows
      .all()
      .filter(
        (cost) =>
          (cost.status === 'approved' || cost.status === 'funding') &&
          cost.deadline.getTime() <= by.getTime(),
      );
    return Promise.resolve(rows.length);
  }
}
