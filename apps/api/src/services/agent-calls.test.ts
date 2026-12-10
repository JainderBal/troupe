import { beforeEach, describe, expect, it } from 'vitest';
import type { AgentToolCall } from '../domain/agent-calls.js';
import { NotFound } from '../domain/errors.js';
import type { AgentToolCallRepository } from '../repositories/agent-tool-calls.js';
import { MemoryAgentToolCallRepository } from '../repositories/memory/agent-tool-calls.js';
import { MemoryStore } from '../repositories/memory/store.js';
import { MemoryUnitOfWork } from '../repositories/memory/unit-of-work.js';
import { RecordingErrorReporter } from '../testing/error-reporter.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { createRecordingTelemetry } from '../testing/telemetry.js';
import type { AgentCallSeen } from './agent-activity.js';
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
  /** What agent activity was told of each call (#30). */
  let seen: AgentCallSeen[];

  function service(
    agentToolCalls: AgentToolCallRepository = calls,
    activity = {
      seen: (call: AgentCallSeen) => {
        seen.push(call);
        return Promise.resolve();
      },
    },
  ) {
    const store = new MemoryStore();
    return new AgentCallService({
      unitOfWork: new MemoryUnitOfWork(store, logger),
      agentToolCalls,
      activity,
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
    seen = [];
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
      statsSince: () => Promise.resolve([]),
    };

    expect(await service(failing).track(caller, call, () => Promise.resolve('done'))).toBe('done');
    expect(logger.find('agent tool call could not be recorded')).toMatchObject({
      level: 'error',
      fields: { err: 'audit table locked' },
    });
  });
  it('tells agent activity of every call: its task and effect only when it worked (#30)', async () => {
    const agentCalls = service();
    interface Found {
      readonly id: string;
      readonly projectId: string;
    }
    const start = {
      tool: 'start_work',
      projectId: null,
      projectOf: (task: Found) => task.projectId,
      taskOf: (task: Found): string | null => task.id,
      session: 'start' as const,
    };
    const task: Found = { id: 'task-trailer', projectId: 'project-summer' };
    await agentCalls.track(caller, start, () => Promise.resolve(task));
    clock.advance({ ms: 5 });
    await agentCalls.track(caller, call, () => Promise.resolve({ projects: [] }));
    clock.advance({ ms: 5 });
    const refusal = new NotFound('task_not_found', 'No such task.');
    await expect(agentCalls.track(caller, start, () => Promise.reject(refusal))).rejects.toBe(
      refusal,
    );
    // A tool that names a task's session but found no task starts nothing.
    await agentCalls.track(caller, { ...start, taskOf: () => null }, () => Promise.resolve(task));

    const at = (ms: number) => new Date(Date.parse('2026-02-01T10:00:00.000Z') + ms);
    expect(seen).toEqual([
      {
        userId: 'user-ada',
        tool: 'start_work',
        at: at(0),
        projectId: 'project-summer',
        taskId: 'task-trailer',
        effect: 'start',
      },
      {
        userId: 'user-ada',
        tool: 'list_projects',
        at: at(5),
        projectId: 'project-spring',
        taskId: null,
        effect: null,
      },
      {
        userId: 'user-ada',
        tool: 'start_work',
        at: at(10),
        projectId: null,
        taskId: null,
        effect: null,
      },
      {
        userId: 'user-ada',
        tool: 'start_work',
        at: at(10),
        projectId: 'project-summer',
        taskId: null,
        effect: null,
      },
    ]);
  });

  it('traces each call, counts it by tool and outcome, and reports only a crash (#59)', async () => {
    const recording = createRecordingTelemetry();
    const errors = new RecordingErrorReporter();
    const traced = new AgentCallService({
      unitOfWork: new MemoryUnitOfWork(new MemoryStore(), logger),
      agentToolCalls: calls,
      activity: { seen: () => Promise.resolve() },
      ids: new SequentialIds(),
      clock,
      logger,
      telemetry: recording.telemetry,
      errors,
    });
    const crash = new Error('database went away');

    await traced.track(caller, call, () => Promise.resolve('done'));
    await expect(
      traced.track(caller, call, () => Promise.reject(new NotFound('project_not_found', 'No.'))),
    ).rejects.toThrow();
    await expect(traced.track(caller, call, () => Promise.reject(crash))).rejects.toBe(crash);

    const tool = { 'troupe.mcp.tool': 'list_projects' };
    expect(recording.spans().map((span) => [span.name, span.attributes])).toEqual([
      ['mcp.tool list_projects', tool],
      ['mcp.tool list_projects', { ...tool, 'error.type': 'project_not_found' }],
      ['mcp.tool list_projects', { ...tool, 'error.type': 'Error' }],
    ]);
    const counted = (await recording.metrics()).filter(
      (metric) => metric.name === 'troupe.mcp.tool.calls',
    );
    expect(counted.map(({ attributes, value }) => [attributes['outcome'], value])).toEqual(
      expect.arrayContaining([
        ['ok', 1],
        ['refused', 1],
        ['failed', 1],
      ]),
    );
    expect(errors.reports).toEqual([
      { error: crash, context: { source: 'mcp', where: 'list_projects' } },
    ]);
  });

  it("keeps the call's outcome when its activity cannot be counted, and logs that", async () => {
    const failing = { seen: () => Promise.reject(new Error('sessions table locked')) };
    const agentCalls = service(calls, failing);
    expect(await agentCalls.track(caller, call, () => Promise.resolve('done'))).toBe('done');
    const crash = new Error('database went away');
    await expect(agentCalls.track(caller, call, () => Promise.reject(crash))).rejects.toBe(crash);
    expect(await recorded()).toHaveLength(2);
    expect(logger.find('agent activity could not be recorded')).toMatchObject({
      level: 'error',
      fields: { tool: 'list_projects', tokenId: 'token-studio', err: 'sessions table locked' },
    });
  });
});
