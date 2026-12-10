import { and, asc, desc, eq, inArray, lt, max, type SQL } from 'drizzle-orm';
import { NotFound } from '../../domain/errors.js';
import type { ClosedStatus, TermsProposal } from '../../domain/terms.js';
import {
  proposalNotFoundMessage,
  proposalOpen,
  type ProposalsQuery,
  proposalVersionTaken,
  type TermsRepository,
} from '../../repositories/terms.js';
import { constraintOf } from './errors.js';
import { payLineColumns, sourceOf, splitLineOf } from './pay-lines.js';
import {
  termsAcceptances,
  termsDeliverables,
  termsProposals,
  termsSources,
  termsSplitLines,
} from './schema/terms.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

type ProposalRow = typeof termsProposals.$inferSelect;

function rethrow(error: unknown): never {
  const constraint = constraintOf(error);
  if (constraint === 'terms_proposals_open_key') throw proposalOpen();
  if (constraint === 'terms_proposals_project_version_key') throw proposalVersionTaken();
  throw error;
}

export class PostgresTermsRepository implements TermsRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insert(proposal: TermsProposal): Promise<void> {
    const db = this.#uow.transaction('TermsRepository.insert');
    const { deliverables, split, sources, acceptances, ...row } = proposal;
    try {
      await db.insert(termsProposals).values(row);
    } catch (error) {
      rethrow(error);
    }
    if (deliverables.length > 0) {
      await db
        .insert(termsDeliverables)
        .values(
          deliverables.map((item, position) => ({ proposalId: proposal.id, position, ...item })),
        );
    }
    if (split.length > 0) {
      await db.insert(termsSplitLines).values(
        split.map((line, position) => ({
          proposalId: proposal.id,
          position,
          ...payLineColumns(line),
        })),
      );
    }
    if (sources.length > 0) {
      await db
        .insert(termsSources)
        .values(
          sources.map((source, position) => ({ proposalId: proposal.id, position, ...source })),
        );
    }
    if (acceptances.length > 0) {
      await db
        .insert(termsAcceptances)
        .values(acceptances.map((acceptance) => ({ proposalId: proposal.id, ...acceptance })));
    }
  }

  async get(projectId: string, version: number): Promise<TermsProposal | null> {
    const [proposal] = await this.#select(
      and(eq(termsProposals.projectId, projectId), eq(termsProposals.version, version)),
    );
    return proposal ?? null;
  }

  async getOpen(projectId: string): Promise<TermsProposal | null> {
    const [proposal] = await this.#select(
      and(eq(termsProposals.projectId, projectId), eq(termsProposals.status, 'open')),
    );
    return proposal ?? null;
  }

  async latestVersion(projectId: string): Promise<number> {
    const [row] = await this.#uow
      .executor()
      .select({ latest: max(termsProposals.version) })
      .from(termsProposals)
      .where(eq(termsProposals.projectId, projectId));
    return row?.latest ?? 0;
  }

  async close(id: string, status: ClosedStatus, at: Date): Promise<void> {
    const updated = await this.#uow
      .executor()
      .update(termsProposals)
      .set({ status, closedAt: at })
      .where(eq(termsProposals.id, id))
      .returning({ id: termsProposals.id });
    if (updated.length === 0) throw new NotFound('proposal_not_found', proposalNotFoundMessage());
  }

  async addAcceptance(id: string, userId: string, at: Date): Promise<boolean> {
    const exists = await this.#uow
      .executor()
      .select({ id: termsProposals.id })
      .from(termsProposals)
      .where(eq(termsProposals.id, id));
    if (exists.length === 0) throw new NotFound('proposal_not_found', proposalNotFoundMessage());
    const inserted = await this.#uow
      .executor()
      .insert(termsAcceptances)
      .values({ proposalId: id, userId, acceptedAt: at })
      .onConflictDoNothing()
      .returning({ userId: termsAcceptances.userId });
    return inserted.length > 0;
  }

  async list(projectId: string, query: ProposalsQuery): Promise<TermsProposal[]> {
    const conditions: SQL[] = [eq(termsProposals.projectId, projectId)];
    if (query.before !== null) conditions.push(lt(termsProposals.version, query.before));
    return this.#select(and(...conditions), query.limit + 1);
  }

  /** Proposals matching `where`, newest first, with their parts. */
  async #select(where: SQL | undefined, limit?: number): Promise<TermsProposal[]> {
    const db = this.#uow.executor();
    const selected = db
      .select()
      .from(termsProposals)
      .where(where)
      .orderBy(desc(termsProposals.version));
    const rows: ProposalRow[] = limit === undefined ? await selected : await selected.limit(limit);
    if (rows.length === 0) return [];
    const ids = rows.map(({ id }) => id);
    const deliverables = await db
      .select()
      .from(termsDeliverables)
      .where(inArray(termsDeliverables.proposalId, ids))
      .orderBy(asc(termsDeliverables.position));
    const lines = await db
      .select()
      .from(termsSplitLines)
      .where(inArray(termsSplitLines.proposalId, ids))
      .orderBy(asc(termsSplitLines.position));
    const sources = await db
      .select()
      .from(termsSources)
      .where(inArray(termsSources.proposalId, ids))
      .orderBy(asc(termsSources.position));
    const acceptances = await db
      .select()
      .from(termsAcceptances)
      .where(inArray(termsAcceptances.proposalId, ids))
      .orderBy(asc(termsAcceptances.acceptedAt), asc(termsAcceptances.userId));
    return rows.map((row) => ({
      ...row,
      deliverables: deliverables
        .filter(({ proposalId }) => proposalId === row.id)
        .map(({ key, userId, description, quantity, dueDate }) => ({
          key,
          userId,
          description,
          quantity,
          dueDate,
        })),
      split: lines.filter(({ proposalId }) => proposalId === row.id).map(splitLineOf),
      sources: sources.filter(({ proposalId }) => proposalId === row.id).map(sourceOf),
      acceptances: acceptances
        .filter(({ proposalId }) => proposalId === row.id)
        .map(({ userId, acceptedAt }) => ({ userId, acceptedAt })),
    }));
  }
}
