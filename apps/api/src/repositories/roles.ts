import { NotFound } from '../domain/errors.js';
import type { Role } from '../domain/roles.js';

export function roleNotFound(): NotFound {
  return new NotFound('role_not_found', 'Role not found.');
}

/** Open roles (#91), going with their project. A project keeps a few, so they come unpaged. */
export interface RoleRepository {
  insert(role: Role): Promise<void>;
  get(projectId: string, id: string): Promise<Role | null>;
  /**
   * Saves the role as it is now.
   * @throws NotFound `role_not_found`
   */
  update(role: Role): Promise<void>;
  /** The project's roles, open and closed, in their order: by position, ties by id. */
  list(projectId: string): Promise<Role[]>;
}

/** By position, then id, comparing bytes as Postgres does `collate "C"` text and uuids. */
export function inRoleOrder(a: Role, b: Role): number {
  if (a.position !== b.position) return a.position < b.position ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
