import { Conflict } from '../../domain/errors.js';
import type { DataExport } from '../../domain/data-exports.js';
import type { PrivacyRequest } from '../../domain/privacy-requests.js';
import type { DataExportRepository } from '../data-exports.js';
import type { PrivacyRequestRepository } from '../privacy-requests.js';
import { type UnitOfWork, UnitOfWorkRequiredError } from '../unit-of-work.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

/** An export as kept, its archive with it. */
interface StoredExport extends DataExport {
  readonly archive: string | null;
}

function exportOf({ archive: _archive, ...dataExport }: StoredExport): DataExport {
  return dataExport;
}

function newestFirst(a: DataExport, b: DataExport): number {
  return b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}

/** Exports of people's own data (#58) in the memory store. */
export class MemoryDataExportRepository implements DataExportRepository {
  readonly #rows: MemoryTable<StoredExport>;
  readonly #uow: UnitOfWork;

  constructor(store: MemoryStore, uow: UnitOfWork) {
    this.#rows = new MemoryTable(store, 'data_exports');
    this.#uow = uow;
  }

  insert(dataExport: DataExport): Promise<void> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('DataExportRepository.insert'));
    }
    this.#rows.insert({ ...dataExport, archive: null });
    return Promise.resolve();
  }

  get(userId: string, id: string): Promise<DataExport | null> {
    const row = this.#rows.get(id);
    return Promise.resolve(row === null || row.userId !== userId ? null : exportOf(row));
  }

  getById(id: string): Promise<DataExport | null> {
    const row = this.#rows.get(id);
    return Promise.resolve(row === null ? null : exportOf(row));
  }

  listOf(userId: string): Promise<DataExport[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter((row) => row.userId === userId)
        .map(exportOf)
        .sort(newestFirst),
    );
  }

  saveArchive(dataExport: DataExport, archive: string): Promise<boolean> {
    const row = this.#rows.get(dataExport.id);
    if (row === null || row.status !== 'pending') return Promise.resolve(false);
    this.#rows.update({ ...dataExport, archive });
    return Promise.resolve(true);
  }

  archive(id: string): Promise<string | null> {
    return Promise.resolve(this.#rows.get(id)?.archive ?? null);
  }

  deleteOf(userId: string): Promise<number> {
    const theirs = this.#rows.all().filter((row) => row.userId === userId);
    for (const { id } of theirs) this.#rows.delete(id);
    return Promise.resolve(theirs.length);
  }

  purge(now: Date, staleBefore: Date): Promise<number> {
    const due = this.#rows
      .all()
      .filter((row) =>
        row.status === 'ready'
          ? row.expiresAt!.getTime() <= now.getTime()
          : row.createdAt.getTime() < staleBefore.getTime(),
      );
    for (const { id } of due) this.#rows.delete(id);
    return Promise.resolve(due.length);
  }
}

/** Requests from people with no account (#58) in the memory store. */
export class MemoryPrivacyRequestRepository implements PrivacyRequestRepository {
  readonly #rows: MemoryTable<PrivacyRequest>;
  readonly #uow: UnitOfWork;

  constructor(store: MemoryStore, uow: UnitOfWork) {
    this.#rows = new MemoryTable(store, 'privacy_requests');
    this.#uow = uow;
  }

  insert(request: PrivacyRequest): Promise<void> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('PrivacyRequestRepository.insert'));
    }
    // As Postgres's unique index does.
    if (this.#rows.all().some(({ tokenHash }) => tokenHash === request.tokenHash)) {
      return Promise.reject(
        new Conflict('privacy_request_exists', 'A request with this token already exists.'),
      );
    }
    this.#rows.insert(request);
    return Promise.resolve();
  }

  byTokenHash(hash: string): Promise<PrivacyRequest | null> {
    return Promise.resolve(this.#rows.all().find((row) => row.tokenHash === hash) ?? null);
  }

  update(request: PrivacyRequest): Promise<void> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('PrivacyRequestRepository.update'));
    }
    this.#rows.update(request);
    return Promise.resolve();
  }

  purge(now: Date, doneBefore: Date): Promise<number> {
    const due = this.#rows
      .all()
      .filter((row) =>
        row.status === 'pending'
          ? row.expiresAt.getTime() <= now.getTime()
          : row.createdAt.getTime() < doneBefore.getTime(),
      );
    for (const { id } of due) this.#rows.delete(id);
    return Promise.resolve(due.length);
  }
}
