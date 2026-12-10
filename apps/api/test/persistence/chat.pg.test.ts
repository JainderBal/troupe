import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Channel } from '../../src/domain/chat.js';
import { PostgresChatRepository } from '../../src/infra/db/chat-repository.js';
import { sqlStateOf } from '../../src/infra/db/errors.js';
import { PostgresProjectRepository } from '../../src/infra/db/project-repository.js';
import { PostgresTaskRepository } from '../../src/infra/db/task-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../../src/infra/db/user-repository.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { cascadesWithoutIndex } from '../support/schema.js';
import { chatContract } from './chat.contract.js';

const testDatabase = useTestDatabase();

async function harness() {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const uow = new PostgresUnitOfWork(db, silentLogger);
  return {
    uow,
    users: new PostgresUserRepository(uow),
    projects: new PostgresProjectRepository(uow),
    tasks: new PostgresTaskRepository(uow),
    chat: new PostgresChatRepository(uow),
  };
}

chatContract('postgres', harness);

/** A person, their project, a task in it, and the project's channel, inserted directly. */
async function setting() {
  const { uow, users, projects, tasks, chat } = await harness();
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
    number: 1,
    title: 'Edit the trailer',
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
  const general = await chat.ensureChannel({
    id: randomUUID(),
    projectId,
    kind: 'project',
    taskId: null,
    ownerId: null,
    createdAt: at,
    lastMessageAt: null,
  });
  return { uow, chat, userId, projectId, taskId, channelId: general.id };
}

/** The SQLSTATE a statement failed with, or `ok`. */
function outcome(statement: Promise<unknown>): Promise<string | undefined> {
  return statement.then(
    () => 'ok',
    (error: unknown) => sqlStateOf(error),
  );
}

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

describe('chat in Postgres', () => {
  it('refuses channels that break their rules, and a second one of a kind', async () => {
    const { db } = testDatabase.database;
    const { userId, projectId, taskId } = await setting();
    const insert = (values: { kind: string; task?: string | null; owner?: string | null }) =>
      outcome(
        db.execute(
          sql`insert into channels (id, project_id, kind, task_id, owner_id, created_at)
              values (${randomUUID()}, ${projectId}, ${values.kind}, ${values.task ?? null},
                ${values.owner ?? null}, now())`,
        ),
      );

    expect(await insert({ kind: 'task', task: taskId })).toBe('ok');
    expect(await insert({ kind: 'lane', owner: userId })).toBe('ok');
    // 23505: unique_violation. One project channel (made by `setting`), thread, lane each.
    expect(await insert({ kind: 'project' })).toBe('23505');
    expect(await insert({ kind: 'task', task: taskId })).toBe('23505');
    expect(await insert({ kind: 'lane', owner: userId })).toBe('23505');
    // 23514: check_violation.
    expect(await insert({ kind: 'dm', owner: userId })).toBe('23514');
    expect(await insert({ kind: 'task' })).toBe('23514');
    expect(await insert({ kind: 'lane' })).toBe('23514');
    expect(await insert({ kind: 'lane', owner: userId, task: taskId })).toBe('23514');
    expect(await insert({ kind: 'project', owner: userId })).toBe('23514');
    // 23503: foreign_key_violation, for a task or a person that does not exist.
    expect(await insert({ kind: 'task', task: randomUUID() })).toBe('23503');
    expect(await insert({ kind: 'lane', owner: randomUUID() })).toBe('23503');
  });

  it('refuses messages that break their rules', async () => {
    const { db } = testDatabase.database;
    const { userId, projectId, channelId } = await setting();
    const row = {
      project: projectId,
      channel: channelId,
      author: userId as string | null,
      body: 'Cut is up',
      mentions: [] as string[],
      via: 'web',
      deletedAt: null as string | null,
      deletedBy: null as string | null,
      version: 1,
    };
    const insert = (overrides: Partial<typeof row>) => {
      const values = { ...row, ...overrides };
      return outcome(
        db.execute(
          sql`insert into messages (id, project_id, channel_id, author_id, body, mentions, via,
                created_at, deleted_at, deleted_by, version)
              values (${randomUUID()}, ${values.project}, ${values.channel}, ${values.author},
                ${values.body}, ${`{${values.mentions.join(',')}}`}::uuid[], ${values.via}, now(),
                ${values.deletedAt}, ${values.deletedBy}, ${values.version})`,
        ),
      );
    };
    const now = new Date().toISOString();

    expect(await insert({})).toBe('ok');
    expect(await insert({ mentions: [userId], via: 'claude_code' })).toBe('ok');
    expect(await insert({ author: null, via: 'system' })).toBe('ok');
    expect(await insert({ body: '', deletedAt: now, deletedBy: userId })).toBe('ok');
    // 23514: check_violation.
    expect(await insert({ via: 'email' })).toBe('23514');
    expect(await insert({ via: 'system' })).toBe('23514');
    expect(await insert({ author: null })).toBe('23514');
    expect(await insert({ body: '' })).toBe('23514');
    expect(await insert({ deletedAt: now, deletedBy: userId })).toBe('23514');
    expect(await insert({ body: '', deletedAt: now })).toBe('23514');
    expect(await insert({ body: '', deletedBy: userId })).toBe('23514');
    expect(await insert({ body: '', mentions: [userId], deletedAt: now, deletedBy: userId })).toBe(
      '23514',
    );
    expect(await insert({ version: 0 })).toBe('23514');
    // 23503: foreign_key_violation, for a channel or a person that does not exist, or a channel
    // of another project.
    expect(await insert({ channel: randomUUID() })).toBe('23503');
    expect(await insert({ author: randomUUID() })).toBe('23503');
    expect(await insert({ project: randomUUID() })).toBe('23503');
  });

  it('deletes channels and messages with their task or project through indexes', async () => {
    expect(await cascadesWithoutIndex(testDatabase.database, ['channels', 'messages'])).toEqual([]);
  });

  it('gives callers ensuring a channel at the same time the same one', async () => {
    const { uow, chat, userId, projectId } = await setting();
    const lane = (): Channel => ({
      id: randomUUID(),
      projectId,
      kind: 'lane',
      taskId: null,
      ownerId: userId,
      createdAt: new Date(),
      lastMessageAt: null,
    });
    const firstAdded = gate();
    const secondWaits = gate();

    // The first adds the lane and holds its unit open until the second waits on it.
    const first = uow.run(async () => {
      const added = await chat.ensureChannel(lane());
      firstAdded.open();
      await secondWaits.opened;
      return added;
    });
    await firstAdded.opened;
    const second = uow.run(() => chat.ensureChannel(lane()));
    await expect
      .poll(async () => {
        const waiting = await testDatabase.database.db.execute<{ count: number }>(
          sql`select count(*)::int as count from pg_stat_activity
              where datname = current_database() and wait_event_type = 'Lock'`,
        );
        return waiting.rows[0]?.count;
      })
      .toBe(1);
    secondWaits.open();

    const [added, found] = await Promise.all([first, second]);
    expect(found).toEqual(added);
  });
});
