import { describe, expect, it } from 'vitest';
import {
  AGENT_IDLE_AFTER_MS,
  type AgentSession,
  finished,
  opened,
  sessionStatus,
  touched,
} from './agent-sessions.js';

const START = new Date('2026-02-01T10:00:00.000Z');

function at(minutes: number): Date {
  return new Date(START.getTime() + minutes * 60_000);
}

const OWNER = {
  id: '00000000-0000-7000-8000-000000000001',
  projectId: '00000000-0000-7000-8000-000000000002',
  taskId: '00000000-0000-7000-8000-000000000003',
  userId: '00000000-0000-7000-8000-000000000004',
};

describe('agent sessions', () => {
  it('open with their first call', () => {
    expect(opened(OWNER, { tool: 'start_work', at: START })).toEqual({
      ...OWNER,
      startedAt: START,
      lastSeenAt: START,
      finishedAt: null,
      toolCallCount: 1,
      lastTool: 'start_work',
    });
  });

  it('count every later call, and are seen at the latest', () => {
    let session = opened(OWNER, { tool: 'start_work', at: START });
    session = touched(session, { tool: 'read_notes', at: at(5) });
    session = touched(session, { tool: 'post_update', at: at(9) });
    expect(session).toMatchObject({
      startedAt: START,
      lastSeenAt: at(9),
      toolCallCount: 3,
      lastTool: 'post_update',
    });
    // A call made before the latest, that ended after it, counts without moving it back.
    expect(touched(session, { tool: 'read_chat', at: at(8) })).toMatchObject({
      lastSeenAt: at(9),
      toolCallCount: 4,
      lastTool: 'post_update',
    });
  });

  it('go from working to idle without calls, back with one, and finish at the latest', () => {
    let session: AgentSession = opened(OWNER, { tool: 'start_work', at: START });
    expect(sessionStatus(session, START)).toBe('working');
    const idleAt = new Date(START.getTime() + AGENT_IDLE_AFTER_MS);
    expect(sessionStatus(session, new Date(idleAt.getTime() - 1))).toBe('working');
    expect(sessionStatus(session, idleAt)).toBe('idle');

    session = touched(session, { tool: 'get_task_brief', at: at(45) });
    expect(sessionStatus(session, at(45))).toBe('working');
    session = finished(touched(session, { tool: 'finish_work', at: at(50) }));
    expect(session.finishedAt).toEqual(at(50));
    expect(sessionStatus(session, at(50))).toBe('finished');
    expect(sessionStatus(session, at(500))).toBe('finished');
  });

  it('count no calls once finished', () => {
    const done = finished(opened(OWNER, { tool: 'finish_work', at: START }));
    expect(done).toMatchObject({ startedAt: START, finishedAt: START, toolCallCount: 1 });
    expect(() => touched(done, { tool: 'read_chat', at: at(1) })).toThrow(/finished/);
  });
});
