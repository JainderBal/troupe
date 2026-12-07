import { MemoryAgentTokenRepository } from '../../src/repositories/memory/agent-tokens.js';
import { MemoryAgentToolCallRepository } from '../../src/repositories/memory/agent-tool-calls.js';
import { MemoryProjectRepository } from '../../src/repositories/memory/projects.js';
import { MemoryStore } from '../../src/repositories/memory/store.js';
import { MemoryUnitOfWork } from '../../src/repositories/memory/unit-of-work.js';
import { MemoryUserRepository } from '../../src/repositories/memory/users.js';
import { MemoryLogger } from '../../src/testing/memory-logger.js';
import { agentToolCallContract } from './agent-tool-calls.contract.js';

agentToolCallContract('memory', () => {
  const store = new MemoryStore();
  const uow = new MemoryUnitOfWork(store, new MemoryLogger());
  return Promise.resolve({
    users: new MemoryUserRepository(store, uow),
    projects: new MemoryProjectRepository(store, uow),
    agentTokens: new MemoryAgentTokenRepository(store),
    agentToolCalls: new MemoryAgentToolCallRepository(store),
  });
});
