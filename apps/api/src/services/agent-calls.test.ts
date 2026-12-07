import { beforeEach, describe, expect, it } from 'vitest';
import type { AgentToolCall } from '../domain/agent-calls.js';
import { NotFound } from '../domain/errors.js';
import type { AgentToolCallRepository } from '../repositories/agent-tool-calls.js';
import { MemoryAgentToolCallRepository } from '../repositories/memory/agent-tool-calls.js';
import { MemoryStore } from '../repositories/memory/store.js';
import { MemoryUnitOfWork } from '../repositories/memory/unit-of-work.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { type AgentCaller, AgentCallService } from './agent-calls.js';

const caller: AgentCaller = {
  actor: { userId: 'user-ada', via: 'claude_code' },
  tokenId: 'token-studio',
};
const call = { tool: 'list_projects', projectId: 'project-spring' };

describe('AgentCallService', () => {
  let clock: FixedClock;
  let logger: MemoryLogger;
  let calls: MemoryAgentToolCallRepository;

  function service(agentToolCalls: AgentToolCallRepository = calls) {
    const store = new MemoryStore();
    return new AgentCallService({
      unitOfWork: new MemoryUnitOfWork(store, logger),
      agentToolCalls,
      ids: new SequentialIds(),
      clock,
      logger,
    });
  }

  async function recorded(): Promise<AgentToolCall[]> {
    return calls.listForToken(caller.tokenId, 10);
  }

  beforeEach(() => {
    clock = new FixedClock('2026-02-01T10:00:00.000Z');
    logger = new MemoryLogger();
    calls = new MemoryAgentToolCallRepository(new MemoryStore());
  });

  it('records a call that worked, with its tool, project and how long it took', async () => {
    const result = await service().track(caller, call, () => {
      clock.advance({ ms: 25 });
      return Promise.resolve({ projects: [] });
    });

    expect(result).toEqual({ projects: [] });
    expect(await recorded()).toEqual([
      {
        id: expect.any(String) as string,
        tokenId: 'token-studio',
        userId: 'user-ada',
        tool: 'list_projects',
        projectId: 'project-spring',
        outcome: 'ok',
        errorCode: null,
        durationMs: 25,
        createdAt: new Date('2026-02-01T10:00:00.000Z'),
      },
    ]);
  });

  it('records the project a call acted in, when its result shows it (#28)', async () => {
    const agentCalls = service();
    const byRef = {
      tool: 'start_work',
      projectId: null,
      projectOf: (task: { projectId: string }) => task.projectId,
    };
    await agentCalls.track(caller, byRef, () => Promise.resolve({ projectId: 'project-summer' }));
    clock.advance({ ms: 1 });
    // A refused call keeps the project it named: none here.
    const refusal = new NotFound('task_not_found', 'No such task.');
    await expect(agentCalls.track(caller, byRef, () => Promise.reject(refusal))).rejects.toBe(
      refusal,
    );

    expect(await recorded()).toMatchObject([
      { tool: 'start_work', projectId: null, outcome: 'error' },
      { tool: 'start_work', projectId: 'project-summer', outcome: 'ok' },
    ]);
  });

  it('records a refusal with its code, and passes it on unlogged', async () => {
    const refusal = new NotFound('project_not_found', 'No such project.');
    await expect(service().track(caller, call, () => Promise.reject(refusal))).rejects.toBe(
      refusal,
    );

    expect(await recorded()).toMatchObject([{ outcome: 'error', errorCode: 'project_not_found' }]);
    expect(logger.find('agent tool failed')).toBeUndefined();
  });

  it('records a crash as internal_error, and logs it', async () => {
    const crash = new Error('database went away');
    await expect(service().track(caller, call, () => Promise.reject(crash))).rejects.toBe(crash);

    expect(await recorded()).toMatchObject([{ outcome: 'error', errorCode: 'internal_error' }]);
    expect(logger.find('agent tool failed')).toMatchObject({
      level: 'error',
      fields: { tool: 'list_projects', tokenId: 'token-studio' },
    });
  });

  it("keeps the call's outcome when it cannot be recorded, and logs that", async () => {
    const failing: AgentToolCallRepository = {
      insert: () => Promise.reject(new Error('audit table locked')),
      listForToken: () => Promise.resolve([]),
      purgeBefore: () => Promise.resolve(0),
    };

    expect(await service(failing).track(caller, call, () => Promise.resolve('done'))).toBe('done');
    expect(logger.find('agent tool call could not be recorded')).toMatchObject({
      level: 'error',
      fields: { err: 'audit table locked' },
    });
  });
});
