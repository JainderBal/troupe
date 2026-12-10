import type { CancelRequest } from '../../domain/cancel-requests.js';
import {
  type CancelRequestRepository,
  cancelRequestOpen,
  type SentWarning,
  type ShipByWarningRepository,
} from '../cancel-requests.js';
import { type UnitOfWork, UnitOfWorkRequiredError } from '../unit-of-work.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

/** Cancel requests in the memory store, each with its approvals. */
export class MemoryCancelRequestRepository implements CancelRequestRepository {
  readonly #rows: MemoryTable<CancelRequest>;
  readonly #uow: UnitOfWork;

  constructor(store: MemoryStore, uow: UnitOfWork) {
    this.#rows = new MemoryTable(store, 'cancel_requests');
    this.#uow = uow;
  }

  insert(request: CancelRequest): Promise<void> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('CancelRequestRepository.insert'));
    }
    // Like the table's unique index: one open request per project.
    const open = this.#rows
      .all()
      .some((row) => row.projectId === request.projectId && row.status === 'open');
    if (request.status === 'open' && open) return Promise.reject(cancelRequestOpen());
    this.#rows.insert(request);
    return Promise.resolve();
  }

  update(request: CancelRequest): Promise<void> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('CancelRequestRepository.update'));
    }
    const stored = this.#rows.get(request.id);
    if (stored === null) {
      return Promise.reject(new Error(`Cancel request ${request.id} is not stored.`));
    }
    // Like the approvals table: one each, never taken back.
    const gained = request.approvals.filter(
      ({ userId }) => !stored.approvals.some((kept) => kept.userId === userId),
    );
    this.#rows.update({ ...request, approvals: [...stored.approvals, ...gained] });
    return Promise.resolve();
  }

  get(projectId: string, requestId: string): Promise<CancelRequest | null> {
    const row = this.#rows.get(requestId);
    return Promise.resolve(row?.projectId === projectId ? row : null);
  }

  open(projectId: string): Promise<CancelRequest | null> {
    return Promise.resolve(
      this.#rows.all().find((row) => row.projectId === projectId && row.status === 'open') ?? null,
    );
  }

  latest(projectId: string): Promise<CancelRequest | null> {
    const newest = this.#rows
      .all()
      .filter((row) => row.projectId === projectId)
      .sort(
        (a, b) =>
          b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
      );
    return Promise.resolve(newest[0] ?? null);
  }
}

interface WarningRow extends SentWarning {
  readonly id: string;
  readonly projectId: string;
  readonly shipBy: string;
  readonly sentAt: Date;
}

/** The 90-day rule's warnings in the memory store. */
export class MemoryShipByWarningRepository implements ShipByWarningRepository {
  readonly #rows: MemoryTable<WarningRow>;
  readonly #uow: UnitOfWork;

  constructor(store: MemoryStore, uow: UnitOfWork) {
    this.#rows = new MemoryTable(store, 'ship_by_warnings');
    this.#uow = uow;
  }

  record(projectId: string, shipBy: string, warning: SentWarning, at: Date): Promise<boolean> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('ShipByWarningRepository.record'));
    }
    // Like the table's primary key.
    const id = `${projectId}:${shipBy}:${warning.days}`;
    if (this.#rows.get(id) !== null) return Promise.resolve(false);
    this.#rows.insert({ id, projectId, shipBy, ...warning, sentAt: at });
    return Promise.resolve(true);
  }

  sent(projectId: string, shipBy: string): Promise<SentWarning[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter((row) => row.projectId === projectId && row.shipBy === shipBy)
        .sort((a, b) => b.days - a.days)
        .map(({ days, sentOn }) => ({ days, sentOn })),
    );
  }
}
