import { MemoryInvitationRepository } from '../../src/repositories/memory/invitations.js';
import {
  MemoryMembershipRepository,
  MemoryProjectRepository,
} from '../../src/repositories/memory/projects.js';
import { MemoryStore } from '../../src/repositories/memory/store.js';
import { MemoryUnitOfWork } from '../../src/repositories/memory/unit-of-work.js';
import { MemoryUserRepository } from '../../src/repositories/memory/users.js';
import { MemoryLogger } from '../../src/testing/memory-logger.js';
import { invitationContract } from './invitations.contract.js';

invitationContract('memory', () => {
  const store = new MemoryStore();
  const uow = new MemoryUnitOfWork(store, new MemoryLogger());
  return Promise.resolve({
    uow,
    users: new MemoryUserRepository(store, uow),
    projects: new MemoryProjectRepository(store, uow),
    memberships: new MemoryMembershipRepository(store),
    invitations: new MemoryInvitationRepository(store, uow),
  });
});
