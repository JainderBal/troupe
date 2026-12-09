import type { Role } from '../../domain/roles.js';
import { inRoleOrder, type RoleRepository, roleNotFound } from '../roles.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

export const ROLES = 'roles';

export class MemoryRoleRepository implements RoleRepository {
  readonly #rows: MemoryTable<Role>;

  constructor(store: MemoryStore) {
    this.#rows = new MemoryTable(store, ROLES);
  }

  insert(role: Role): Promise<void> {
    this.#rows.insert(role);
    return Promise.resolve();
  }

  get(projectId: string, id: string): Promise<Role | null> {
    const role = this.#rows.get(id);
    return Promise.resolve(role?.projectId === projectId ? role : null);
  }

  update(role: Role): Promise<void> {
    if (this.#rows.get(role.id)?.projectId !== role.projectId) {
      return Promise.reject(roleNotFound());
    }
    this.#rows.update(role);
    return Promise.resolve();
  }

  list(projectId: string): Promise<Role[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter((role) => role.projectId === projectId)
        .sort(inRoleOrder),
    );
  }
}
