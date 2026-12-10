import type { PageVisitCount } from '../../domain/public-pages.js';
import { inVisitOrder, type PageVisit, type PageVisitRepository } from '../page-visits.js';
import { UnitOfWorkRequiredError } from '../unit-of-work.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';
import type { MemoryUnitOfWork } from './unit-of-work.js';

export const PAGE_VISITS = 'page_visits';
export const PAGE_VISITORS = 'page_visitors';

/** A day's count, keyed as Postgres keys it: project, day and member (or nobody). */
interface VisitRow extends PageVisitCount {
  readonly id: string;
  readonly projectId: string;
}

interface VisitorRow {
  readonly id: string;
  readonly projectId: string;
  readonly countedAt: Date;
}

interface SaltRow {
  /** The day. */
  readonly id: string;
  readonly salt: string;
}

export class MemoryPageVisitRepository implements PageVisitRepository {
  readonly #visits: MemoryTable<VisitRow>;
  readonly #visitors: MemoryTable<VisitorRow>;
  readonly #salts: MemoryTable<SaltRow>;
  readonly #uow: MemoryUnitOfWork;

  constructor(store: MemoryStore, uow: MemoryUnitOfWork) {
    this.#visits = new MemoryTable(store, PAGE_VISITS);
    this.#visitors = new MemoryTable(store, PAGE_VISITORS);
    this.#salts = new MemoryTable(store, 'page_visit_salts');
    this.#uow = uow;
  }

  count(visit: PageVisit, since: Date): Promise<boolean> {
    // Units run one at a time, so in one, nothing else counts in between.
    if (!this.#uow.isActive()) {
      return Promise.reject(new UnitOfWorkRequiredError('PageVisitRepository.count'));
    }
    const visitorId = `${visit.projectId}:${visit.visitorKey}`;
    const seen = this.#visitors.get(visitorId);
    if (seen !== null && seen.countedAt.getTime() > since.getTime()) return Promise.resolve(false);
    const visitor = { id: visitorId, projectId: visit.projectId, countedAt: visit.at };
    if (seen === null) this.#visitors.insert(visitor);
    else this.#visitors.update(visitor);

    const countId = `${visit.projectId}:${visit.day}:${visit.memberId ?? ''}`;
    const counted = this.#visits.get(countId);
    if (counted === null) {
      this.#visits.insert({
        id: countId,
        projectId: visit.projectId,
        day: visit.day,
        memberId: visit.memberId,
        visits: 1,
      });
    } else {
      this.#visits.update({ ...counted, visits: counted.visits + 1 });
    }
    return Promise.resolve(true);
  }

  list(projectId: string, since: string): Promise<PageVisitCount[]> {
    return Promise.resolve(
      this.#visits
        .all()
        .filter((row) => row.projectId === projectId && row.day >= since)
        .map(({ day, memberId, visits }) => ({ day, memberId, visits }))
        .sort(inVisitOrder),
    );
  }

  memberTotal(projectId: string, memberId: string): Promise<number> {
    return Promise.resolve(
      this.#visits
        .all()
        .filter((row) => row.projectId === projectId && row.memberId === memberId)
        .reduce((total, row) => total + row.visits, 0),
    );
  }

  salt(day: string, candidate: string): Promise<string> {
    const stored = this.#salts.get(day);
    if (stored !== null) return Promise.resolve(stored.salt);
    this.#salts.insert({ id: day, salt: candidate });
    return Promise.resolve(candidate);
  }

  purgeVisitors(before: Date): Promise<number> {
    return Promise.resolve(
      this.#purge(this.#visitors, (row) => row.countedAt.getTime() < before.getTime()),
    );
  }

  purgeSalts(day: string): Promise<number> {
    return Promise.resolve(this.#purge(this.#salts, (row) => row.id < day));
  }

  #purge<T extends { readonly id: string }>(
    table: MemoryTable<T>,
    expired: (row: T) => boolean,
  ): number {
    let purged = 0;
    for (const row of table.all()) {
      if (expired(row) && table.delete(row.id)) purged += 1;
    }
    return purged;
  }
}
