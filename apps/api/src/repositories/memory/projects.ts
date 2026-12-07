import { Conflict, NotFound } from '../../domain/errors.js';
import type { Membership, Project } from '../../domain/projects.js';
import type {
  MemberProject,
  MemberProjectsQuery,
  MembershipRepository,
  ProjectRepository,
} from '../projects.js';
import { UnitOfWorkRequiredError } from '../unit-of-work.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';
import type { MemoryUnitOfWork } from './unit-of-work.js';

function memberships(store: MemoryStore): MemoryTable<Membership> {
  return new MemoryTable(store, 'project_members');
}

export class MemoryProjectRepository implements ProjectRepository {
  readonly #rows: MemoryTable<Project>;
  readonly #memberships: MemoryTable<Membership>;
  readonly #uow: MemoryUnitOfWork;

  constructor(store: MemoryStore, uow: MemoryUnitOfWork) {
    this.#rows = new MemoryTable(store, 'projects');
    this.#memberships = memberships(store);
    this.#uow = uow;
  }

  insert(project: Project): Promise<void> {
    this.#rows.insert(project);
    return Promise.resolve();
  }

  get(id: string): Promise<Project | null> {
    return Promise.resolve(this.#rows.get(id));
  }

  getForUpdate(id: string): Promise<Project | null> {
    // Units run one at a time, so holding the unit is holding the lock.
    if (!this.#uow.isActive()) return Promise.reject(new UnitOfWorkRequiredError('getForUpdate'));
    return this.get(id);
  }

  update(project: Project): Promise<void> {
    if (this.#rows.update(project)) return Promise.resolve();
    return Promise.reject(new NotFound('project_not_found', 'Project not found.'));
  }

  delete(id: string): Promise<void> {
    for (const membership of this.#memberships.all()) {
      if (membership.projectId === id) this.#memberships.delete(membership.id);
    }
    this.#rows.delete(id);
    return Promise.resolve();
  }

  listForMember(userId: string, query: MemberProjectsQuery): Promise<MemberProject[]> {
    const roles = new Map(
      this.#memberships
        .all()
        .filter((membership) => membership.userId === userId)
        .map((membership) => [membership.projectId, membership.role]),
    );
    const rows = this.#rows
      .all()
      .flatMap((project) => {
        const role = roles.get(project.id);
        return role === undefined ? [] : [{ project, role }];
      })
      .filter(({ project }) => query.status === null || project.status === query.status)
      .filter(({ project }) => query.after === null || project.id < query.after)
      .sort((a, b) => (a.project.id < b.project.id ? 1 : -1));
    return Promise.resolve(rows.slice(0, query.limit + 1));
  }
}

export class MemoryMembershipRepository implements MembershipRepository {
  readonly #rows: MemoryTable<Membership>;

  constructor(store: MemoryStore) {
    this.#rows = memberships(store);
  }

  insert(membership: Membership): Promise<void> {
    const taken = this.#rows
      .all()
      .some(
        (other) => other.projectId === membership.projectId && other.userId === membership.userId,
      );
    if (taken) {
      return Promise.reject(
        new Conflict('membership_exists', 'This user is already a member of the project.'),
      );
    }
    this.#rows.insert(membership);
    return Promise.resolve();
  }

  get(projectId: string, userId: string): Promise<Membership | null> {
    return Promise.resolve(
      this.#rows
        .all()
        .find((membership) => membership.projectId === projectId && membership.userId === userId) ??
        null,
    );
  }

  count(projectId: string): Promise<number> {
    return Promise.resolve(
      this.#rows.all().filter((membership) => membership.projectId === projectId).length,
    );
  }
}
