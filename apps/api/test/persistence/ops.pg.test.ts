import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { sqlStateOf } from '../../src/infra/db/errors.js';
import { PostgresOpsRepository } from '../../src/infra/db/ops-repository.js';
import { PostgresProjectRepository } from '../../src/infra/db/project-repository.js';
import { PostgresTaskRepository } from '../../src/infra/db/task-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../../src/infra/db/user-repository.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { opsContract } from './ops.contract.js';

const testDatabase = useTestDatabase();

async function harness() {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const uow = new PostgresUnitOfWork(db, silentLogger);
  return {
    users: new PostgresUserRepository(uow),
    projects: new PostgresProjectRepository(uow),
    tasks: new PostgresTaskRepository(uow),
    ops: new PostgresOpsRepository(uow),
  };
}

opsContract('postgres', harness);

/** A person, two projects of theirs, and an ops task in the first, inserted directly. */
async function setting() {
  const { users, projects, tasks } = await harness();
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
  const [projectId, otherProjectId] = [randomUUID(), randomUUID()];
  for (const id of [projectId, otherProjectId]) {
    await projects.insert({
      id,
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
  }
  const taskId = randomUUID();
  await tasks.insert({
    id: taskId,
    projectId,
    number: 1,
    title: 'Book the venue',
    description: null,
    kind: 'ops',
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
  return { userId, projectId, otherProjectId, taskId };
}

/** The SQLSTATE a statement failed with, or `ok`. */
function outcome(statement: Promise<unknown>): Promise<string | undefined> {
  return statement.then(
    () => 'ok',
    (error: unknown) => sqlStateOf(error),
  );
}

describe('ops tasks in Postgres', () => {
  it('compares checklist ranks byte by byte, whatever the database collation', async () => {
    const { db } = testDatabase.database;
    const result = await db.execute(
      sql`select collation_name from information_schema.columns
          where table_name = 'checklist_items' and column_name = 'rank'`,
    );
    expect(result.rows).toEqual([{ collation_name: 'C' }]);
  });

  it('refuses checklist items that break its rules', async () => {
    const { db } = testDatabase.database;
    const { userId, projectId, otherProjectId, taskId } = await setting();
    const row = {
      project: projectId,
      task: taskId,
      done: false,
      doneBy: null as string | null,
      doneAt: null as string | null,
      assignee: null as string | null,
      rank: 'i',
      version: 1,
    };
    const insert = (overrides: Partial<typeof row>) => {
      const values = { ...row, ...overrides };
      return outcome(
        db.execute(
          sql`insert into checklist_items (id, project_id, task_id, text, done, done_by, done_at,
                assignee_id, rank, created_by, created_at, updated_at, version)
              values (${randomUUID()}, ${values.project}, ${values.task}, 'Call the venue',
                ${values.done}, ${values.doneBy}, ${values.doneAt}, ${values.assignee},
                ${values.rank}, ${userId}, now(), now(), ${values.version})`,
        ),
      );
    };
    const now = new Date().toISOString();

    expect(await insert({})).toBe('ok');
    expect(await insert({ done: true, doneBy: userId, doneAt: now, assignee: userId })).toBe('ok');
    // 23514: check_violation.
    expect(await insert({ done: true })).toBe('23514');
    expect(await insert({ done: true, doneBy: userId })).toBe('23514');
    expect(await insert({ doneBy: userId, doneAt: now })).toBe('23514');
    expect(await insert({ doneAt: now })).toBe('23514');
    expect(await insert({ rank: 'i0' })).toBe('23514');
    expect(await insert({ rank: 'I' })).toBe('23514');
    expect(await insert({ version: 0 })).toBe('23514');
    // 23503: foreign_key_violation, for a task or a person that does not exist, or a task of
    // another project.
    expect(await insert({ task: randomUUID() })).toBe('23503');
    expect(await insert({ assignee: randomUUID() })).toBe('23503');
    expect(await insert({ project: otherProjectId })).toBe('23503');
  });

  it('refuses ops details with an unknown category, a link that is not https, or no task in their project', async () => {
    const { db } = testDatabase.database;
    const { userId, projectId, otherProjectId, taskId } = await setting();
    const insert = (values: { project?: string; task?: string; category?: string; url?: string }) =>
      outcome(
        db.execute(
          sql`insert into ops_details (task_id, project_id, category, vendor_url, updated_by,
                updated_at)
              values (${values.task ?? taskId}, ${values.project ?? projectId},
                ${values.category ?? null}, ${values.url ?? null}, ${userId}, now())
              on conflict (task_id) do nothing`,
        ),
      );

    expect(await insert({ category: 'catering' })).toBe('23514');
    expect(await insert({ url: 'http://oldmill.example' })).toBe('23514');
    expect(await insert({ url: 'javascript:alert(1)' })).toBe('23514');
    // Before any row is there: a conflicting insert does nothing, and checks nothing.
    expect(await insert({ task: randomUUID() })).toBe('23503');
    expect(await insert({ project: otherProjectId })).toBe('23503');
    expect(await insert({ category: 'venue', url: 'https://oldmill.example/' })).toBe('ok');
    expect(await insert({})).toBe('ok');
  });
});
