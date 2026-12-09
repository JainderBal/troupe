import { Conflict } from '../domain/errors.js';
import { isUuid } from '../domain/ids.js';
import { rankBetween } from '../domain/ranks.js';
import {
  assertSharesFit,
  changedRole,
  MAX_ROLES,
  type NewRoleInput,
  parseNewRole,
  parseRoleChanges,
  type Role,
  type RoleFields,
  type RoleStatus,
  roleInvalid,
  withStatus,
} from '../domain/roles.js';
import type { Actor } from '../domain/users.js';
import { assertVersion, FIRST_VERSION, nextVersion } from '../domain/versioning.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { Logger } from '../ports/logger.js';
import { type RoleRepository, roleNotFound } from '../repositories/roles.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { Authz } from './authz.js';
import type { EventRecorder } from './events.js';

export interface RoleServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly roles: RoleRepository;
  readonly authz: Authz;
  readonly events: EventRecorder;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  readonly logger: Logger;
}

/**
 * Open roles (#91). Members, and their Claude Code, read a project's roles; owners write them,
 * close and reopen them and put them in order. Every change takes the project's row lock, so the
 * open roles' share offers are checked against each other one change at a time. A role closes by
 * itself once its slots are filled (#94).
 */
export class RoleService {
  readonly #deps: RoleServiceDeps;

  constructor(deps: RoleServiceDeps) {
    this.#deps = deps;
  }

  /**
   * The project's roles, open and closed, in their order.
   *
   * @throws NotFound or InvalidState from `Authz`
   */
  async list(actor: Actor, projectId: string): Promise<Role[]> {
    const { authz, roles } = this.#deps;
    await authz.require(actor, projectId, 'project.read');
    return roles.list(projectId);
  }

  /**
   * Opens a role, last in the project's list.
   *
   * @throws Validation `role_invalid`, before anything is loaded, or for shares over the total
   * @throws Conflict `too_many_roles`
   * @throws NotFound, Forbidden or InvalidState from `Authz`
   */
  async create(actor: Actor, projectId: string, input: NewRoleInput): Promise<Role> {
    const details = parseNewRole(input);
    const { unitOfWork, authz, roles, events, ids, clock, logger } = this.#deps;
    const role = await unitOfWork.run(async () => {
      await authz.require(actor, projectId, 'role.manage', { forUpdate: true });
      const existing = await roles.list(projectId);
      if (existing.length >= MAX_ROLES) {
        throw new Conflict(
          'too_many_roles',
          `A project has at most ${MAX_ROLES} roles. Change one you have instead.`,
        );
      }
      const now = clock.now();
      const role: Role = {
        id: ids.next(),
        projectId,
        ...details,
        status: 'open',
        position: rankBetween(existing.at(-1)?.position ?? null, null),
        createdAt: now,
        updatedAt: now,
        version: FIRST_VERSION,
      };
      assertSharesFit(existing, role);
      await roles.insert(role);
      await events.record({
        type: 'role.opened',
        projectId,
        actor,
        audience: { kind: 'everyone' },
        payload: { roleId: role.id, title: role.title },
      });
      return role;
    });
    logger.info({ projectId, roleId: role.id }, 'role opened');
    return role;
  }

  /**
   * Changes a role as of the version the owner last loaded. A paid or in-person role stays for
   * adults only. A change that changes nothing leaves the role at its version and records nothing.
   *
   * @throws Validation `role_invalid`, for the fields before anything is loaded, for the rules
   *   across them, or for shares over the total
   * @throws NotFound `role_not_found`, or NotFound, Forbidden or InvalidState from `Authz`
   * @throws PreconditionFailed `stale_version`
   */
  async update(
    actor: Actor,
    projectId: string,
    roleId: string,
    expectedVersion: number,
    input: RoleFields,
  ): Promise<Role> {
    const changes = parseRoleChanges(input);
    const { unitOfWork, authz, roles, events, clock, logger } = this.#deps;
    const { role, fields } = await unitOfWork.run(async () => {
      await authz.require(actor, projectId, 'role.manage', { forUpdate: true });
      const current = await this.#role(projectId, roleId);
      assertVersion(current.version, expectedVersion, 'role');
      const change = changedRole(current, changes, clock.now());
      if (change.fields.length === 0) return change;
      if (change.fields.includes('pay') || change.fields.includes('slots')) {
        assertSharesFit(await roles.list(projectId), change.role);
      }
      await roles.update(change.role);
      await events.record({
        type: 'role.updated',
        projectId,
        actor,
        audience: { kind: 'everyone' },
        payload: { roleId: change.role.id, title: change.role.title, fields: [...change.fields] },
      });
      return change;
    });
    if (fields.length > 0) logger.info({ projectId, roleId, fields }, 'role updated');
    return role;
  }

  /**
   * Closes a role: it leaves the project page and takes no applications. Closing a closed role
   * changes nothing.
   *
   * @throws NotFound `role_not_found`, or NotFound, Forbidden or InvalidState from `Authz`
   */
  close(actor: Actor, projectId: string, roleId: string): Promise<Role> {
    return this.#setStatus(actor, projectId, roleId, 'closed');
  }

  /**
   * Opens a closed role again, if the open roles' shares still leave room for it. Reopening an
   * open role changes nothing.
   *
   * @throws Validation `role_invalid` (`shares_over_total`)
   * @throws NotFound `role_not_found`, or NotFound, Forbidden or InvalidState from `Authz`
   */
  reopen(actor: Actor, projectId: string, roleId: string): Promise<Role> {
    return this.#setStatus(actor, projectId, roleId, 'open');
  }

  /**
   * Puts a role after another of the project's roles, or first. A role already there is left as
   * it is. A new place is `role.reordered`, which the activity feed leaves out.
   *
   * @throws Validation `role_invalid` (`position_invalid`) for an `afterId` that is no other role
   * @throws NotFound `role_not_found`, or NotFound, Forbidden or InvalidState from `Authz`
   */
  async move(
    actor: Actor,
    projectId: string,
    roleId: string,
    afterId: string | null,
  ): Promise<Role> {
    const { unitOfWork, authz, roles, events, clock, logger } = this.#deps;
    const { role, changed } = await unitOfWork.run(async () => {
      await authz.require(actor, projectId, 'role.manage', { forUpdate: true });
      const current = await this.#role(projectId, roleId);
      const others = (await roles.list(projectId)).filter(({ id }) => id !== current.id);
      const at = afterId === null ? 0 : others.findIndex(({ id }) => id === afterId) + 1;
      if (at === 0 && afterId !== null) {
        throw roleInvalid([
          {
            path: 'afterId',
            code: 'position_invalid',
            message: 'Put the role after another of the project’s roles, or first.',
          },
        ]);
      }
      const before = others[at - 1]?.position ?? null;
      const next = others[at]?.position ?? null;
      const inPlace =
        (before === null || current.position > before) &&
        (next === null || current.position < next);
      if (inPlace) return { role: current, changed: false };

      const updated: Role = {
        ...current,
        position: rankBetween(before, next),
        updatedAt: clock.now(),
        version: nextVersion(current.version),
      };
      await roles.update(updated);
      await events.record({
        type: 'role.reordered',
        projectId,
        actor,
        audience: { kind: 'everyone' },
        payload: { roleId: updated.id },
      });
      return { role: updated, changed: true };
    });
    if (changed) logger.info({ projectId, roleId }, 'role moved');
    return role;
  }

  async #setStatus(
    actor: Actor,
    projectId: string,
    roleId: string,
    status: RoleStatus,
  ): Promise<Role> {
    const { unitOfWork, authz, roles, events, clock, logger } = this.#deps;
    const { role, changed } = await unitOfWork.run(async () => {
      await authz.require(actor, projectId, 'role.manage', { forUpdate: true });
      const current = await this.#role(projectId, roleId);
      const updated = withStatus(current, status, clock.now());
      if (updated === current) return { role: current, changed: false };
      if (status === 'open') assertSharesFit(await roles.list(projectId), updated);
      await roles.update(updated);
      await events.record({
        type: status === 'open' ? 'role.opened' : 'role.closed',
        projectId,
        actor,
        audience: { kind: 'everyone' },
        payload: { roleId: updated.id, title: updated.title },
      });
      return { role: updated, changed: true };
    });
    if (changed)
      logger.info({ projectId, roleId }, status === 'open' ? 'role reopened' : 'role closed');
    return role;
  }

  async #role(projectId: string, roleId: string): Promise<Role> {
    const role = isUuid(roleId) ? await this.#deps.roles.get(projectId, roleId) : null;
    if (role === null) throw roleNotFound();
    return role;
  }
}
