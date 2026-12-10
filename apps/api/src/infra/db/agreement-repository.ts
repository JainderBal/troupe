import { and, asc, desc, eq, inArray, lt, lte, type SQL } from 'drizzle-orm';
import type { Agreement } from '../../domain/agreements.js';
import {
  agreementExists,
  type AgreementRepository,
  type AgreementsQuery,
  agreementVersionTaken,
} from '../../repositories/agreements.js';
import { constraintOf } from './errors.js';
import { payLineColumns, sourceOf, splitLineOf } from './pay-lines.js';
import {
  agreementAcceptances,
  agreementDeliverables,
  agreements,
  agreementSources,
  agreementSplitLines,
} from './schema/agreements.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

type AgreementRow = typeof agreements.$inferSelect;

function rethrow(error: unknown): never {
  const constraint = constraintOf(error);
  if (constraint === 'agreements_project_version_key') throw agreementVersionTaken();
  if (constraint === 'agreements_proposal_key') throw agreementExists();
  throw error;
}

export class PostgresAgreementRepository implements AgreementRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insert(agreement: Agreement): Promise<void> {
    const db = this.#uow.transaction('AgreementRepository.insert');
    const { deliverables, split, sources, acceptedBy, ...row } = agreement;
    try {
      await db.insert(agreements).values(row);
    } catch (error) {
      rethrow(error);
    }
    const agreementId = agreement.id;
    if (deliverables.length > 0) {
      await db
        .insert(agreementDeliverables)
        .values(deliverables.map((item, position) => ({ agreementId, position, ...item })));
    }
    if (split.length > 0) {
      await db
        .insert(agreementSplitLines)
        .values(
          split.map((line, position) => ({ agreementId, position, ...payLineColumns(line) })),
        );
    }
    if (sources.length > 0) {
      await db
        .insert(agreementSources)
        .values(sources.map((source, position) => ({ agreementId, position, ...source })));
    }
    if (acceptedBy.length > 0) {
      await db
        .insert(agreementAcceptances)
        .values(acceptedBy.map((acceptance) => ({ agreementId, ...acceptance })));
    }
  }

  async get(projectId: string, version: number): Promise<Agreement | null> {
    const [agreement] = await this.#select(
      and(eq(agreements.projectId, projectId), eq(agreements.version, version)),
    );
    return agreement ?? null;
  }

  async current(projectId: string): Promise<Agreement | null> {
    const [agreement] = await this.#select(eq(agreements.projectId, projectId), 1);
    return agreement ?? null;
  }

  async at(projectId: string, time: Date): Promise<Agreement | null> {
    const [agreement] = await this.#select(
      and(eq(agreements.projectId, projectId), lte(agreements.effectiveFrom, time)),
      1,
    );
    return agreement ?? null;
  }

  async list(projectId: string, query: AgreementsQuery): Promise<Agreement[]> {
    const conditions: SQL[] = [eq(agreements.projectId, projectId)];
    if (query.before !== null) conditions.push(lt(agreements.version, query.before));
    return this.#select(and(...conditions), query.limit + 1);
  }

  /** Agreements matching `where`, newest first, with their parts. */
  async #select(where: SQL | undefined, limit?: number): Promise<Agreement[]> {
    const db = this.#uow.executor();
    const selected = db.select().from(agreements).where(where).orderBy(desc(agreements.version));
    const rows: AgreementRow[] = limit === undefined ? await selected : await selected.limit(limit);
    if (rows.length === 0) return [];
    const ids = rows.map(({ id }) => id);
    const deliverables = await db
      .select()
      .from(agreementDeliverables)
      .where(inArray(agreementDeliverables.agreementId, ids))
      .orderBy(asc(agreementDeliverables.position));
    const lines = await db
      .select()
      .from(agreementSplitLines)
      .where(inArray(agreementSplitLines.agreementId, ids))
      .orderBy(asc(agreementSplitLines.position));
    const sources = await db
      .select()
      .from(agreementSources)
      .where(inArray(agreementSources.agreementId, ids))
      .orderBy(asc(agreementSources.position));
    const acceptances = await db
      .select()
      .from(agreementAcceptances)
      .where(inArray(agreementAcceptances.agreementId, ids))
      .orderBy(asc(agreementAcceptances.acceptedAt), asc(agreementAcceptances.userId));
    return rows.map((row) => ({
      ...row,
      deliverables: deliverables
        .filter(({ agreementId }) => agreementId === row.id)
        .map(({ key, userId, description, quantity, dueDate }) => ({
          key,
          userId,
          description,
          quantity,
          dueDate,
        })),
      split: lines.filter(({ agreementId }) => agreementId === row.id).map(splitLineOf),
      sources: sources.filter(({ agreementId }) => agreementId === row.id).map(sourceOf),
      acceptedBy: acceptances
        .filter(({ agreementId }) => agreementId === row.id)
        .map(({ userId, acceptedAt }) => ({ userId, acceptedAt })),
    }));
  }
}
