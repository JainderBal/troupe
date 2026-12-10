import type { TimePosition } from '../../domain/pagination.js';
import type { SecurityEvent } from '../../domain/security-events.js';
import type { SecurityEventQuery, SecurityEventRepository } from '../security-events.js';
import { type UnitOfWork, UnitOfWorkRequiredError } from '../unit-of-work.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Newest first, ties by id, highest first: ids compare as text, as Postgres compares uuids. */
function newestFirst(a: SecurityEvent, b: SecurityEvent): number {
  return b.occurredAt.getTime() - a.occurredAt.getTime() || compare(b.id, a.id);
}

function before(event: SecurityEvent, position: TimePosition): boolean {
  const time = event.occurredAt.getTime() - position.createdAt.getTime();
  return time < 0 || (time === 0 && event.id < position.id);
}

/** People's security logs (#57) in the memory store. */
export class MemorySecurityEventRepository implements SecurityEventRepository {
  readonly #rows: MemoryTable<SecurityEvent>;
  readonly #uow: UnitOfWork;

  constructor(store: MemoryStore, uow: UnitOfWork) {
    this.#rows = new MemoryTable(store, 'security_events');
    this.#uow = uow;
  }

  insert(event: SecurityEvent): Promise<boolean> {
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('SecurityEventRepository.insert'));
    }
    if (this.#rows.get(event.id) !== null) return Promise.resolve(false);
    this.#rows.insert(event);
    return Promise.resolve(true);
  }

  listOf(userId: string, query: SecurityEventQuery): Promise<SecurityEvent[]> {
    const { after, limit } = query;
    return Promise.resolve(
      this.#rows
        .all()
        .filter((row) => row.userId === userId && (after === null || before(row, after)))
        .sort(newestFirst)
        .slice(0, limit + 1),
    );
  }

  deleteOf(userId: string): Promise<number> {
    const theirs = this.#rows.all().filter((row) => row.userId === userId);
    for (const { id } of theirs) this.#rows.delete(id);
    return Promise.resolve(theirs.length);
  }
}
