import { randomUUID } from 'node:crypto';
import type { Membership, Role } from '../domain/projects.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { Logger } from '../ports/logger.js';
import {
  MemoryMembershipRepository,
  MemoryProjectRepository,
} from '../repositories/memory/projects.js';
import { Authz } from '../services/authz.js';
import { EventRecorder } from '../services/events.js';
import { ProjectService } from '../services/projects.js';
import type { MemoryIdentity } from './identity.js';

/** Projects over the same memory store as `identity`, as the container wires them. */
export type MemoryProjects = ReturnType<typeof createMemoryProjects>;

export function createMemoryProjects(
  identity: MemoryIdentity,
  deps: { readonly clock: Clock; readonly ids: IdGenerator; readonly logger: Logger },
) {
  const { store, unitOfWork, users, outbox } = identity;
  const projectRepository = new MemoryProjectRepository(store, unitOfWork);
  const memberships = new MemoryMembershipRepository(store);
  const authz = new Authz({ projects: projectRepository, memberships });
  const projects = new ProjectService({
    unitOfWork,
    projects: projectRepository,
    memberships,
    users,
    authz,
    events: new EventRecorder({ outbox, ids: deps.ids, clock: deps.clock }),
    ...deps,
  });
  return { projects, projectRepository, memberships, authz };
}

/**
 * Puts a user in a project directly, for tests that need a second member before invitations
 * (#15) can add one.
 */
export async function addMember(
  memory: MemoryProjects,
  projectId: string,
  userId: string,
  role: Role = 'member',
): Promise<Membership> {
  const membership: Membership = {
    id: randomUUID(),
    projectId,
    userId,
    role,
    joinedAt: new Date('2026-02-01T10:00:00.000Z'),
  };
  await memory.memberships.insert(membership);
  return membership;
}
