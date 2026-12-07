import { MemoryNoteRepository } from '../../src/repositories/memory/notes.js';
import { MemoryProjectRepository } from '../../src/repositories/memory/projects.js';
import { MemoryStore } from '../../src/repositories/memory/store.js';
import { MemoryTaskProposalRepository } from '../../src/repositories/memory/task-proposals.js';
import { MemoryTaskRepository } from '../../src/repositories/memory/tasks.js';
import { MemoryUnitOfWork } from '../../src/repositories/memory/unit-of-work.js';
import { MemoryUserRepository } from '../../src/repositories/memory/users.js';
import { MemoryLogger } from '../../src/testing/memory-logger.js';
import { taskProposalContract } from './task-proposals.contract.js';

taskProposalContract('memory', () => {
  const store = new MemoryStore();
  const uow = new MemoryUnitOfWork(store, new MemoryLogger());
  return Promise.resolve({
    proposals: new MemoryTaskProposalRepository(store),
    notes: new MemoryNoteRepository(store),
    projects: new MemoryProjectRepository(store, uow),
    tasks: new MemoryTaskRepository(store),
    users: new MemoryUserRepository(store, uow),
  });
});
