import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { sqlStateOf } from '../../src/infra/db/errors.js';
import {
  PostgresMembershipRepository,
  PostgresProjectRepository,
} from '../../src/infra/db/project-repository.js';
import { PostgresTaskRepository } from '../../src/infra/db/task-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../../src/infra/db/user-repository.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { cascadesWithoutIndex } from '../support/schema.js';
import { taskContract } from './tasks.contract.js';

const testDatabase = useTestDatabase();

async function harness() {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const uow = new PostgresUnitOfWork(db, silentLogger);
  return {
    users: new PostgresUserRepository(uow),
    projects: new PostgresProjectRepository(uow),
    memberships: new PostgresMembershipRepository(uow),
    tasks: new PostgresTaskRepository(uow),
  };
}

taskContract('postgres', harness);

describe('tasks in Postgres', () => {
  it('compares ranks byte by byte, whatever the database collation', async () => {
    const { db } = testDatabase.database;
    const result = await db.execute(
      sql`select collation_name from information_schema.columns
          where table_name = 'tasks' and column_name = 'rank'`,
    );
    expect(result.rows).toEqual([{ collation_name: 'C' }]);
  });

  it('refuses rows that break its rules', async () => {
    const { users, projects } = await harness();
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
      status: 'forming',
      activatedAt: null,
      completedAt: null,
      cancelledAt: null,
      createdBy: userId,
      createdAt: at,
      updatedAt: at,
      version: 1,
    });
    let numbers = 0;
    const row = {
      project: projectId,
      number: null as number | null,
      kind: 'work',
      assignee: null as string | null,
      status: 'todo',
      reason: null as string | null,
      doneAt: null as string | null,
      priority: 'normal',
      rank: 'i',
      version: 1,
    };
    const insert = (overrides: Partial<typeof row>) => {
      const values = { ...row, ...overrides };
      const number = values.number ?? (numbers += 1);
      return db
        .execute(
          sql`insert into tasks (id, project_id, number, title, kind, assignee_id, status,
                blocked_reason, done_at, priority, labels, rank, requires_review, created_by,
                created_at, updated_at, version)
              values (${randomUUID()}, ${values.project}, ${number}, 'Task', ${values.kind},
                ${values.assignee}, ${values.status}, ${values.reason},
                ${values.doneAt}::timestamptz, ${values.priority}, '{}', ${values.rank}, false,
                ${userId}, now(), now(), ${values.version})`,
        )
        .then(
          () => 'ok',
          (error: unknown) => sqlStateOf(error),
        );
    };

    expect(await insert({})).toBe('ok');
    expect(await insert({ status: 'blocked', reason: 'Waiting on the venue' })).toBe('ok');
    expect(await insert({ status: 'done', doneAt: at.toISOString() })).toBe('ok');
    // 23514: check_violation.
    expect(await insert({ kind: 'chore' })).toBe('23514');
    expect(await insert({ status: 'archived' })).toBe('23514');
    expect(await insert({ priority: 'someday' })).toBe('23514');
    expect(await insert({ status: 'blocked' })).toBe('23514');
    expect(await insert({ reason: 'Not blocked' })).toBe('23514');
    // Done exactly while it has a done time.
    expect(await insert({ status: 'done' })).toBe('23514');
    expect(await insert({ doneAt: at.toISOString() })).toBe('23514');
    expect(await insert({ rank: 'i0' })).toBe('23514');
    expect(await insert({ rank: 'I' })).toBe('23514');
    expect(await insert({ rank: '' })).toBe('23514');
    expect(await insert({ version: 0 })).toBe('23514');
    expect(await insert({ number: 0 })).toBe('23514');
    // 23505: unique_violation, for a number the project has given already.
    expect(await insert({ number: 1 })).toBe('23505');
    // 23503: foreign_key_violation, for a project or a person that does not exist.
    expect(await insert({ project: randomUUID() })).toBe('23503');
    expect(await insert({ assignee: randomUUID() })).toBe('23503');

    const counter = (lastNumber: number, project = projectId) =>
      db
        .execute(
          sql`insert into task_counters (project_id, last_number)
              values (${project}, ${lastNumber})`,
        )
        .then(
          () => 'ok',
          (error: unknown) => sqlStateOf(error),
        );
    expect(await counter(0)).toBe('23514');
    expect(await counter(1, randomUUID())).toBe('23503');
    expect(await counter(1)).toBe('ok');
    expect(await cascadesWithoutIndex(testDatabase.database, ['tasks', 'task_counters'])).toEqual(
      [],
    );
  });
});
