import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { PostgresAgentSessionRepository } from '../../src/infra/db/agent-session-repository.js';
import { sqlStateOf } from '../../src/infra/db/errors.js';
import { PostgresProjectRepository } from '../../src/infra/db/project-repository.js';
import { PostgresTaskRepository } from '../../src/infra/db/task-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../../src/infra/db/user-repository.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { cascadesWithoutIndex } from '../support/schema.js';
import { agentSessionContract } from './agent-sessions.contract.js';

const testDatabase = useTestDatabase();

async function harness() {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const unitOfWork = new PostgresUnitOfWork(db, silentLogger);
  return {
    sessions: new PostgresAgentSessionRepository(unitOfWork),
    unitOfWork,
    projects: new PostgresProjectRepository(unitOfWork),
    tasks: new PostgresTaskRepository(unitOfWork),
    users: new PostgresUserRepository(unitOfWork),
  };
}

agentSessionContract('postgres', harness);

describe('agent sessions in Postgres', () => {
  it('refuse rows that break their rules', async () => {
    const { users, projects, tasks } = await harness();
    const { db } = testDatabase.database;
    const at = new Date('2026-03-01T09:00:00.000Z');
    const userId = randomUUID();
    await users.provision({
      id: userId,
      clerkUserId: `user_${userId}`,
      email: null,
      emailVerified: false,
      displayName: 'Creator',
      avatarUrl: null,
      timezone: 'UTC',
      clerkUpdatedAt: null,
      createdAt: at,
    });
    const projectId = randomUUID();
    await projects.insert({
      id: projectId,
      title: 'Rules',
      description: null,
      pitchVideoUrl: null,
      plan: null,
      pageStatus: 'draft',
      pageToken: null,
      pageOpenedAt: null,
      pageClosedAt: null,
      timezone: 'UTC',
      status: 'active',
      activatedAt: at,
      completedAt: null,
      cancelledAt: null,
      createdBy: userId,
      createdAt: at,
      updatedAt: at,
      version: 1,
    });
    const taskId = randomUUID();
    await tasks.insert({
      id: taskId,
      projectId,
      number: await tasks.nextNumber(projectId),
      title: 'Cut the trailer',
      description: null,
      kind: 'work',
      assigneeId: null,
      dueDate: null,
      status: 'todo',
      blockedReason: null,
      doneAt: null,
      priority: 'normal',
      labels: [],
      rank: 'i',
      deliverableKey: null,
      requiresReview: false,
      createdBy: userId,
      createdAt: at,
      updatedAt: at,
      version: 1,
    });

    const row = {
      task: taskId,
      started: '2026-03-01T09:00:00Z',
      seen: '2026-03-01T09:05:00Z',
      finished: null as string | null,
      count: 3,
      tool: 'post_update',
    };
    const insert = (overrides: Partial<typeof row>) => {
      const values = { ...row, ...overrides };
      return db
        .execute(
          sql`insert into agent_sessions (id, project_id, task_id, user_id, started_at,
                last_seen_at, finished_at, tool_call_count, last_tool)
              values (${randomUUID()}, ${projectId}, ${values.task}, ${userId},
                ${values.started}::timestamptz, ${values.seen}::timestamptz,
                ${values.finished}::timestamptz, ${values.count}, ${values.tool})`,
        )
        .then(
          () => 'ok',
          (error: unknown) => sqlStateOf(error),
        );
    };

    expect(await insert({ finished: row.seen })).toBe('ok');
    expect(await insert({})).toBe('ok');
    // 23505: unique_violation, for a second open session of the person's on the task.
    expect(await insert({})).toBe('23505');
    // 23514: check_violation.
    expect(await insert({ finished: row.seen, count: 0 })).toBe('23514');
    expect(await insert({ finished: row.seen, tool: 'Post-Update' })).toBe('23514');
    expect(await insert({ finished: row.seen, seen: '2026-03-01T08:59:00Z' })).toBe('23514');
    expect(await insert({ finished: '2026-03-01T09:06:00Z' })).toBe('23514');
    // 23503: foreign_key_violation, for a task that does not exist.
    expect(await insert({ task: randomUUID(), finished: row.seen })).toBe('23503');

    expect(await cascadesWithoutIndex(testDatabase.database, ['agent_sessions'])).toEqual([]);
  });
});
