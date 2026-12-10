import { asc, eq } from 'drizzle-orm';
import type { CostChange } from '../../domain/cost-changes.js';
import type { CostChangeRepository } from '../../repositories/cost-changes.js';
import { costChanges } from './schema/costs.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

/** Each cost's history (#44) in Postgres. */
export class PostgresCostChangeRepository implements CostChangeRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insert(change: CostChange): Promise<void> {
    const { from, to, by, ...rest } = change;
    await this.#uow
      .transaction('CostChangeRepository.insert')
      .insert(costChanges)
      .values({
        ...rest,
        fromStatus: from,
        toStatus: to,
        actorId: by?.userId ?? null,
        via: by?.via ?? null,
      });
  }

  async ofCost(costId: string): Promise<CostChange[]> {
    const rows = await this.#uow
      .executor()
      .select()
      .from(costChanges)
      .where(eq(costChanges.costId, costId))
      .orderBy(asc(costChanges.at), asc(costChanges.id));
    return rows.map(({ fromStatus, toStatus, actorId, via, ...row }) => ({
      ...row,
      from: fromStatus,
      to: toStatus,
      by: actorId === null || via === null ? null : { userId: actorId, via },
    }));
  }
}
