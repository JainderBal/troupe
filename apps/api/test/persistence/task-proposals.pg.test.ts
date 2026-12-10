import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { sqlStateOf } from '../../src/infra/db/errors.js';
import { PostgresNoteRepository } from '../../src/infra/db/note-repository.js';
import { PostgresProjectRepository } from '../../src/infra/db/project-repository.js';
import { PostgresTaskProposalRepository } from '../../src/infra/db/task-proposal-repository.js';
import { PostgresTaskRepository } from '../../src/infra/db/task-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../../src/infra/db/user-repository.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { cascadesWithoutIndex } from '../support/schema.js';
import { taskProposalContract } from './task-proposals.contract.js';

const testDatabase = useTestDatabase();

async function harness() {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const uow = new PostgresUnitOfWork(db, silentLogger);
  return {
    proposals: new PostgresTaskProposalRepository(uow),
    notes: new PostgresNoteRepository(uow),
    projects: new PostgresProjectRepository(uow),
    tasks: new PostgresTaskRepository(uow),
    users: new PostgresUserRepository(uow),
  };
}

taskProposalContract('postgres', harness);

describe('task proposals and notes in Postgres', () => {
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
      title: 'Cut the trailer',
      kind: 'work',
      status: 'pending',
      via: 'claude_code',
      decidedBy: null as string | null,
      decidedAt: null as string | null,
      task: null as string | null,
      reason: null as string | null,
      sources: 0,
      version: 1,
    };
    const propose = (overrides: Partial<typeof row>) => {
      const values = { ...row, ...overrides };
      const sources = `{${Array.from({ length: values.sources }, () => randomUUID()).join(',')}}`;
      return db
        .execute(
          sql`insert into task_proposals (id, project_id, title, kind, source_message_ids, status,
                proposed_by, via, created_at, decided_by, decided_at, task_id, reject_reason,
                version)
              values (${randomUUID()}, ${projectId}, ${values.title}, ${values.kind},
                ${sources}::uuid[], ${values.status}, ${userId}, ${values.via}, now(),
                ${values.decidedBy}, ${values.decidedAt}::timestamptz, ${values.task},
                ${values.reason}, ${values.version})`,
        )
        .then(
          () => 'ok',
          (error: unknown) => sqlStateOf(error),
        );
    };
    const decided = { decidedBy: userId, decidedAt: at.toISOString() };

    expect(await propose({ sources: 20 })).toBe('ok');
    expect(await propose({ status: 'accepted', ...decided, task: taskId })).toBe('ok');
    // A proposal whose task was deleted since stays accepted.
    expect(await propose({ status: 'accepted', ...decided })).toBe('ok');
    expect(await propose({ status: 'rejected', ...decided, reason: 'Have it' })).toBe('ok');
    // 23514: check_violation.
    expect(await propose({ sources: 21 })).toBe('23514');
    expect(await propose({ title: '' })).toBe('23514');
    expect(await propose({ kind: 'chore' })).toBe('23514');
    expect(await propose({ via: 'system' })).toBe('23514');
    expect(await propose({ status: 'maybe' })).toBe('23514');
    expect(await propose({ ...decided })).toBe('23514');
    expect(await propose({ status: 'accepted' })).toBe('23514');
    expect(await propose({ status: 'accepted', ...decided, reason: 'Why' })).toBe('23514');
    expect(await propose({ status: 'rejected', ...decided, task: taskId })).toBe('23514');
    expect(await propose({ version: 0 })).toBe('23514');
    // 23503: foreign_key_violation, for a task that does not exist.
    expect(await propose({ status: 'accepted', ...decided, task: randomUUID() })).toBe('23503');

    const note = (body: string, via = 'web', task = taskId) =>
      db
        .execute(
          sql`insert into task_notes (id, project_id, task_id, author_id, body, via, created_at)
              values (${randomUUID()}, ${projectId}, ${task}, ${userId}, ${body}, ${via}, now())`,
        )
        .then(
          () => 'ok',
          (error: unknown) => sqlStateOf(error),
        );
    expect(await note('Exported at 4K')).toBe('ok');
    expect(await note('')).toBe('23514');
    expect(await note('Hi', 'system')).toBe('23514');
    expect(await note('Hi', 'web', randomUUID())).toBe('23503');

    expect(
      await cascadesWithoutIndex(testDatabase.database, ['task_proposals', 'task_notes']),
    ).toEqual([]);
  });
});
