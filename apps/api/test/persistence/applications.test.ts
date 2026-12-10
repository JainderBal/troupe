import { MemoryApplicantNoteRepository } from '../../src/repositories/memory/applicant-notes.js';
import { MemoryApplicationRepository } from '../../src/repositories/memory/applications.js';
import { MemoryAssetRepository } from '../../src/repositories/memory/assets.js';
import {
  MemoryMembershipRepository,
  MemoryProjectRepository,
} from '../../src/repositories/memory/projects.js';
import { MemoryRoleRepository } from '../../src/repositories/memory/roles.js';
import { MemoryStore } from '../../src/repositories/memory/store.js';
import { MemoryUnitOfWork } from '../../src/repositories/memory/unit-of-work.js';
import { MemoryUserRepository } from '../../src/repositories/memory/users.js';
import { MemoryLogger } from '../../src/testing/memory-logger.js';
import { applicationContract } from './applications.contract.js';

applicationContract('memory', () => {
  const store = new MemoryStore();
  const unitOfWork = new MemoryUnitOfWork(store, new MemoryLogger());
  return Promise.resolve({
    applications: new MemoryApplicationRepository(store),
    applicantNotes: new MemoryApplicantNoteRepository(store),
    assets: new MemoryAssetRepository(store),
    projects: new MemoryProjectRepository(store, unitOfWork),
    memberships: new MemoryMembershipRepository(store),
    roles: new MemoryRoleRepository(store),
    users: new MemoryUserRepository(store, unitOfWork),
  });
});
