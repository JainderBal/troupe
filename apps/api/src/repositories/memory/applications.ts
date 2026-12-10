import {
  type Application,
  applicationExists,
  applicationNotFound,
} from '../../domain/applications.js';
import type { ApplicantNote } from '../../domain/applicant-notes.js';
import type { TimePosition } from '../../domain/pagination.js';
import type { Membership } from '../../domain/projects.js';
import {
  type ApplicantQuery,
  type ApplicationQuery,
  type ApplicationRepository,
  inApplicationOrder,
} from '../applications.js';
import { APPLICANT_NOTES } from './applicant-notes.js';
import { MemoryAssetTables } from './assets.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

export const APPLICATIONS = 'applications';

/** Whether `application` comes after `before` in newest-first order: on the next page. */
function after(application: Application, before: TimePosition | null): boolean {
  return before === null || inApplicationOrder(before, application) < 0;
}

export class MemoryApplicationRepository implements ApplicationRepository {
  readonly #rows: MemoryTable<Application>;
  readonly #memberships: MemoryTable<Membership>;
  readonly #notes: MemoryTable<ApplicantNote>;
  readonly #assets: MemoryAssetTables;

  constructor(store: MemoryStore) {
    this.#rows = new MemoryTable(store, APPLICATIONS);
    this.#memberships = new MemoryTable(store, 'project_members');
    this.#notes = new MemoryTable(store, APPLICANT_NOTES);
    this.#assets = new MemoryAssetTables(store);
  }

  insert(application: Application): Promise<void> {
    if (
      application.status === 'open' &&
      this.#rows
        .all()
        .some(
          (other) =>
            other.status === 'open' &&
            other.projectId === application.projectId &&
            other.applicantId === application.applicantId,
        )
    ) {
      return Promise.reject(applicationExists());
    }
    this.#rows.insert(application);
    return Promise.resolve();
  }

  get(id: string): Promise<Application | null> {
    return Promise.resolve(this.#rows.get(id));
  }

  update(application: Application): Promise<void> {
    if (this.#rows.update(application)) return Promise.resolve();
    return Promise.reject(applicationNotFound());
  }

  openOf(projectId: string, applicantId: string): Promise<Application | null> {
    return Promise.resolve(
      this.#rows
        .all()
        .find(
          (application) =>
            application.status === 'open' &&
            application.projectId === projectId &&
            application.applicantId === applicantId,
        ) ?? null,
    );
  }

  list(projectId: string, query: ApplicationQuery): Promise<Application[]> {
    const { roleId, status, before, limit } = query;
    return Promise.resolve(
      this.#rows
        .all()
        .filter(
          (application) =>
            application.projectId === projectId &&
            (roleId === null || application.roleId === roleId) &&
            (status === null || application.status === status) &&
            after(application, before),
        )
        .sort(inApplicationOrder)
        .slice(0, limit + 1),
    );
  }

  listOf(applicantId: string, query: ApplicantQuery): Promise<Application[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter(
          (application) =>
            application.applicantId === applicantId && after(application, query.before),
        )
        .sort(inApplicationOrder)
        .slice(0, query.limit + 1),
    );
  }

  appliedSince(applicantId: string, since: Date): Promise<Date[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter(
          (application) =>
            application.applicantId === applicantId &&
            application.createdAt.getTime() > since.getTime(),
        )
        .map(({ createdAt }) => createdAt),
    );
  }

  reviewing(ownerId: string, applicantId: string): Promise<boolean> {
    const owned = new Set(
      this.#memberships
        .all()
        .filter(
          ({ userId, role, leftAt }) => userId === ownerId && role === 'owner' && leftAt === null,
        )
        .map(({ projectId }) => projectId),
    );
    return Promise.resolve(
      this.#rows
        .all()
        .some(
          (application) =>
            application.status === 'open' &&
            application.applicantId === applicantId &&
            owned.has(application.projectId),
        ),
    );
  }

  countReferred(membershipId: string): Promise<number> {
    return Promise.resolve(
      this.#rows.all().filter(({ referredBy }) => referredBy === membershipId).length,
    );
  }

  /** What Postgres cascades as an application goes: the owners' notes on it and its files. */
  purgeDecidedBefore(before: Date): Promise<number> {
    const decided = this.#rows
      .all()
      .filter(
        ({ status, decidedAt }) =>
          status !== 'open' && decidedAt !== null && decidedAt.getTime() < before.getTime(),
      );
    for (const application of decided) {
      for (const note of this.#notes.all()) {
        if (note.applicationId === application.id) this.#notes.delete(note.id);
      }
      for (const asset of this.#assets.assets.all()) {
        if (asset.applicationId === application.id) this.#assets.remove(asset);
      }
      this.#rows.delete(application.id);
    }
    return Promise.resolve(decided.length);
  }
}
