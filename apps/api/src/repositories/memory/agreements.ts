import { type Agreement, inForceAt } from '../../domain/agreements.js';
import {
  agreementExists,
  type AgreementRepository,
  type AgreementsQuery,
  agreementVersionTaken,
} from '../agreements.js';
import { UnitOfWorkRequiredError } from '../unit-of-work.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';
import { byAcceptance } from './terms.js';
import type { MemoryUnitOfWork } from './unit-of-work.js';

/** Agreements with their parts in one row each, as Postgres keeps them across four tables. */
export class MemoryAgreementRepository implements AgreementRepository {
  readonly #rows: MemoryTable<Agreement>;
  readonly #uow: MemoryUnitOfWork;

  constructor(store: MemoryStore, uow: MemoryUnitOfWork) {
    this.#rows = new MemoryTable(store, 'agreements');
    this.#uow = uow;
  }

  insert(agreement: Agreement): Promise<void> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('AgreementRepository.insert'));
    }
    const rows = this.#rows.all();
    if (
      rows.some((row) => row.projectId === agreement.projectId && row.version === agreement.version)
    ) {
      return Promise.reject(agreementVersionTaken());
    }
    if (rows.some((row) => row.proposalId === agreement.proposalId)) {
      return Promise.reject(agreementExists());
    }
    this.#rows.insert({ ...agreement, acceptedBy: [...agreement.acceptedBy].sort(byAcceptance) });
    return Promise.resolve();
  }

  get(projectId: string, version: number): Promise<Agreement | null> {
    return Promise.resolve(this.#of(projectId).find((row) => row.version === version) ?? null);
  }

  current(projectId: string): Promise<Agreement | null> {
    return Promise.resolve(this.#of(projectId)[0] ?? null);
  }

  at(projectId: string, time: Date): Promise<Agreement | null> {
    return Promise.resolve(inForceAt(this.#of(projectId), time));
  }

  list(projectId: string, query: AgreementsQuery): Promise<Agreement[]> {
    return Promise.resolve(
      this.#of(projectId)
        .filter((row) => query.before === null || row.version < query.before)
        .slice(0, query.limit + 1),
    );
  }

  /** The project's agreements, newest first. */
  #of(projectId: string): Agreement[] {
    return this.#rows
      .all()
      .filter((row) => row.projectId === projectId)
      .sort((a, b) => b.version - a.version);
  }
}
