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
import { MembershipService } from '../services/memberships.js';
import { ProjectService } from '../services/projects.js';
import type { MemoryIdentity } from './identity.js';
import { SequentialRefCodes } from './sequential-ref-codes.js';

/** Projects over the same memory store as `identity`, as the container wires them. */
export type MemoryProjects = ReturnType<typeof createMemoryProjects>;

export function createMemoryProjects(
  identity: MemoryIdentity,
  deps: { readonly clock: Clock; readonly ids: IdGenerator; readonly logger: Logger },
) {
  const { store, unitOfWork, users, outbox } = identity;
  const projectRepository = new MemoryProjectRepository(store, unitOfWork);
  const membershipRepository = new MemoryMembershipRepository(store);
  const repositories = { projects: projectRepository, memberships: membershipRepository };
  const authz = new Authz(repositories);
  const events = new EventRecorder({ outbox, ids: deps.ids, clock: deps.clock });
  const refCodes = new SequentialRefCodes();
  const projects = new ProjectService({
    unitOfWork,
    ...repositories,
    users,
    authz,
    events,
    refCodes,
    ...deps,
  });
  const members = new MembershipService({ unitOfWork, ...repositories, authz, events, ...deps });
  return {
    projects,
    members,
    projectRepository,
    membershipRepository,
    authz,
    refCodes,
    clock: deps.clock,
    ids: deps.ids,
  };
}

/**
 * Puts a user in a project directly, for tests that need a second member before invitations
 * (#15) can add one. They join now by the bundle's clock, with the next id, so members added
 * later list later.
 */
export async function addMember(
  memory: MemoryProjects,
  projectId: string,
  userId: string,
  role: Role = 'member',
): Promise<Membership> {
  const membership: Membership = {
    id: memory.ids.next(),
    projectId,
    userId,
    role,
    refCode: memory.refCodes.next(),
    joinedAt: memory.clock.now(),
    leftAt: null,
  };
  await memory.membershipRepository.insert(membership);
  return membership;
}
