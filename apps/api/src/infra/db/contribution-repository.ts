import { and, asc, desc, eq, inArray, isNull, type SQL, sql } from 'drizzle-orm';
import type { Contribution } from '../../domain/contributions.js';
import type {
  ContributionQuery,
  ContributionRepository,
} from '../../repositories/contributions.js';
import { costContributions, costs } from './schema/costs.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

/** Contributions to costs (#43) in Postgres. */
export class PostgresContributionRepository implements ContributionRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insert(contribution: Contribution): Promise<void> {
    await this.#uow
      .transaction('ContributionRepository.insert')
      .insert(costContributions)
      .values(contribution);
  }

  async update(contribution: Contribution): Promise<void> {
    const { id, ...changes } = contribution;
    const updated = await this.#uow
      .transaction('ContributionRepository.update')
      .update(costContributions)
      .set(changes)
      .where(eq(costContributions.id, id))
      .returning({ id: costContributions.id });
    if (updated.length === 0) throw new Error(`Contribution ${id} is not stored.`);
  }

  async get(id: string, options: { forUpdate?: boolean } = {}): Promise<Contribution | null> {
    const query = this.#uow
      .executor()
      .select()
      .from(costContributions)
      .where(eq(costContributions.id, id));
    const [row] = options.forUpdate === true ? await query.for('update') : await query;
    return row ?? null;
  }

  async ofCost(costId: string, options: { forUpdate?: boolean } = {}): Promise<Contribution[]> {
    const query = this.#uow
      .executor()
      .select()
      .from(costContributions)
      .where(eq(costContributions.costId, costId))
      .orderBy(asc(costContributions.createdAt), asc(costContributions.id));
    return options.forUpdate === true ? query.for('update') : query;
  }

  async ofUser(userId: string, query: ContributionQuery): Promise<Contribution[]> {
    const conditions: SQL[] = [eq(costContributions.userId, userId)];
    if (query.status !== null) conditions.push(eq(costContributions.status, query.status));
    if (query.before !== null) {
      conditions.push(
        sql`(${costContributions.createdAt}, ${costContributions.id}) < (${query.before.createdAt}, ${query.before.id})`,
      );
    }
    return this.#uow
      .executor()
      .select()
      .from(costContributions)
      .where(and(...conditions))
      .orderBy(desc(costContributions.createdAt), desc(costContributions.id))
      .limit(query.limit + 1);
  }

  async requested(limit: number): Promise<Contribution[]> {
    return this.#uow
      .executor()
      .select()
      .from(costContributions)
      .where(eq(costContributions.status, 'requested'))
      .orderBy(asc(costContributions.createdAt), asc(costContributions.id))
      .limit(limit);
  }

  async awaitingRelease(limit: number): Promise<Contribution[]> {
    const rows = await this.#uow
      .executor()
      .select({ contribution: costContributions })
      .from(costContributions)
      .innerJoin(costs, eq(costs.id, costContributions.costId))
      .where(
        and(
          eq(costContributions.status, 'paid'),
          isNull(costContributions.releasedAt),
          inArray(costs.status, ['released', 'completed']),
        ),
      )
      .orderBy(asc(costContributions.createdAt), asc(costContributions.id))
      .limit(limit);
    return rows.map(({ contribution }) => contribution);
  }
}
