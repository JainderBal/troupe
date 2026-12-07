import { NotFound } from '../../domain/errors.js';
import type { Acceptance, ClosedStatus, TermsProposal } from '../../domain/terms.js';
import {
  proposalNotFoundMessage,
  proposalOpen,
  type ProposalsQuery,
  proposalVersionTaken,
  type TermsRepository,
} from '../terms.js';
import { UnitOfWorkRequiredError } from '../unit-of-work.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';
import type { MemoryUnitOfWork } from './unit-of-work.js';

/** Earliest first; ties by user id, as Postgres orders them. */
export function byAcceptance(a: Acceptance, b: Acceptance): number {
  return (
    a.acceptedAt.getTime() - b.acceptedAt.getTime() ||
    (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0)
  );
}

/** Proposals with their parts in one row each, as Postgres keeps them across four tables. */
export class MemoryTermsRepository implements TermsRepository {
  readonly #rows: MemoryTable<TermsProposal>;
  readonly #uow: MemoryUnitOfWork;

  constructor(store: MemoryStore, uow: MemoryUnitOfWork) {
    this.#rows = new MemoryTable(store, 'terms_proposals');
    this.#uow = uow;
  }

  insert(proposal: TermsProposal): Promise<void> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('TermsRepository.insert'));
    }
    const mine = this.#rows.all().filter((row) => row.projectId === proposal.projectId);
    if (mine.some((row) => row.version === proposal.version)) {
      return Promise.reject(proposalVersionTaken());
    }
    if (proposal.status === 'open' && mine.some((row) => row.status === 'open')) {
      return Promise.reject(proposalOpen());
    }
    this.#rows.insert({ ...proposal, acceptances: [...proposal.acceptances].sort(byAcceptance) });
    return Promise.resolve();
  }

  get(projectId: string, version: number): Promise<TermsProposal | null> {
    return Promise.resolve(
      this.#find((row) => row.projectId === projectId && row.version === version),
    );
  }

  getOpen(projectId: string): Promise<TermsProposal | null> {
    return Promise.resolve(
      this.#find((row) => row.projectId === projectId && row.status === 'open'),
    );
  }

  latestVersion(projectId: string): Promise<number> {
    return Promise.resolve(
      Math.max(
        0,
        ...this.#rows
          .all()
          .filter((row) => row.projectId === projectId)
          .map(({ version }) => version),
      ),
    );
  }

  close(id: string, status: ClosedStatus, at: Date): Promise<void> {
    const row = this.#rows.get(id);
    if (row === null)
      return Promise.reject(new NotFound('proposal_not_found', proposalNotFoundMessage()));
    this.#rows.update({ ...row, status, closedAt: at });
    return Promise.resolve();
  }

  addAcceptance(id: string, userId: string, at: Date): Promise<boolean> {
    const row = this.#rows.get(id);
    if (row === null)
      return Promise.reject(new NotFound('proposal_not_found', proposalNotFoundMessage()));
    if (row.acceptances.some((acceptance) => acceptance.userId === userId)) {
      return Promise.resolve(false);
    }
    const acceptances = [...row.acceptances, { userId, acceptedAt: at }].sort(byAcceptance);
    this.#rows.update({ ...row, acceptances });
    return Promise.resolve(true);
  }

  list(projectId: string, query: ProposalsQuery): Promise<TermsProposal[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter((row) => row.projectId === projectId)
        .filter((row) => query.before === null || row.version < query.before)
        .sort((a, b) => b.version - a.version)
        .slice(0, query.limit + 1),
    );
  }

  #find(predicate: (row: TermsProposal) => boolean): TermsProposal | null {
    return this.#rows.all().find(predicate) ?? null;
  }
}
