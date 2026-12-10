import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { PostgresAssetRepository } from '../../src/infra/db/asset-repository.js';
import { sqlStateOf } from '../../src/infra/db/errors.js';
import { PostgresProjectRepository } from '../../src/infra/db/project-repository.js';
import { PostgresTaskRepository } from '../../src/infra/db/task-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../../src/infra/db/user-repository.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { cascadesWithoutIndex } from '../support/schema.js';
import { assetContract } from './assets.contract.js';

const testDatabase = useTestDatabase();

async function harness() {
  const { db } = testDatabase.database;
  await db.execute('truncate users, discarded_objects cascade');
  const uow = new PostgresUnitOfWork(db, silentLogger);
  return {
    uow,
    users: new PostgresUserRepository(uow),
    projects: new PostgresProjectRepository(uow),
    tasks: new PostgresTaskRepository(uow),
    assets: new PostgresAssetRepository(uow),
  };
}

assetContract('postgres', harness);

/** A person and their project, inserted directly. */
async function setting() {
  const { users, projects } = await harness();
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
  return { userId, projectId };
}

/** The SQLSTATE a statement failed with, or `ok`. */
function outcome(statement: Promise<unknown>): Promise<string | undefined> {
  return statement.then(
    () => 'ok',
    (error: unknown) => sqlStateOf(error),
  );
}

describe('assets in Postgres', () => {
  it('refuses assets that break their rules', async () => {
    const { db } = testDatabase.database;
    const { userId, projectId } = await setting();
    const file = {
      scope: 'project',
      application: null as string | null,
      kind: 'file',
      status: 'ready',
      name: 'cover.png' as string | null,
      type: 'image/png' as string | null,
      size: 10 as number | null,
      key: 'k' as string | null,
      url: null as string | null,
      via: 'web',
      expires: null as string | null,
      added: new Date().toISOString() as string | null,
    };
    const insert = (overrides: Partial<typeof file>) => {
      const v = { ...file, ...overrides };
      return outcome(
        db.execute(
          sql`insert into assets (id, project_id, scope, application_id, kind, status, title,
                file_name, media_type, size, storage_key, url, added_by, via, created_at,
                expires_at, added_at)
              values (${randomUUID()}, ${projectId}, ${v.scope}, ${v.application}, ${v.kind},
                ${v.status}, 'Title', ${v.name},
                ${v.type}, ${v.size}, ${v.key === 'k' ? randomUUID() : v.key}, ${v.url},
                ${userId}, ${v.via}, now(), ${v.expires}, ${v.added})`,
        ),
      );
    };
    const link = {
      kind: 'link',
      name: null,
      type: null,
      size: null,
      key: null,
      url: 'https://a.b/',
    };
    const later = new Date(Date.now() + 60_000).toISOString();

    expect(await insert({})).toBe('ok');
    expect(await insert({ status: 'pending', expires: later, added: null })).toBe('ok');
    expect(await insert(link)).toBe('ok');
    expect(await insert({ ...link, via: 'claude_code' })).toBe('ok');
    // A file uploaded for an application, finished or not, before it goes in one.
    expect(await insert({ scope: 'application' })).toBe('ok');
    expect(
      await insert({ scope: 'application', status: 'pending', expires: later, added: null }),
    ).toBe('ok');
    // 23514: check_violation.
    expect(await insert({ kind: 'folder' })).toBe('23514');
    expect(await insert({ via: 'system' })).toBe('23514');
    expect(await insert({ size: 0 })).toBe('23514');
    expect(await insert({ name: null })).toBe('23514');
    expect(await insert({ type: null })).toBe('23514');
    expect(await insert({ key: null })).toBe('23514');
    expect(await insert({ url: 'https://a.b/' })).toBe('23514');
    expect(await insert({ ...link, url: null })).toBe('23514');
    expect(await insert({ ...link, size: 10 })).toBe('23514');
    expect(await insert({ ...link, status: 'pending', expires: later, added: null })).toBe('23514');
    expect(await insert({ status: 'pending' })).toBe('23514');
    expect(await insert({ status: 'pending', expires: later })).toBe('23514');
    expect(await insert({ expires: later })).toBe('23514');
    expect(await insert({ added: null })).toBe('23514');
    expect(await insert({ status: 'deleted' })).toBe('23514');
    // An application's link, or a project's asset in an application, or another scope:
    expect(await insert({ ...link, scope: 'application' })).toBe('23514');
    expect(await insert({ application: randomUUID() })).toBe('23514');
    expect(await insert({ scope: 'team' })).toBe('23514');
    // 23503: foreign_key_violation, for an application that does not exist.
    expect(await insert({ scope: 'application', application: randomUUID() })).toBe('23503');
    // 23505: unique_violation, for two files in one object.
    expect(await insert({ key: 'shared' })).toBe('ok');
    expect(await insert({ key: 'shared' })).toBe('23505');
  });

  it('refuses a message that neither says nor carries anything', async () => {
    const { db } = testDatabase.database;
    const { userId, projectId } = await setting();
    const channelId = randomUUID();
    await db.execute(
      sql`insert into channels (id, project_id, kind, created_at)
          values (${channelId}, ${projectId}, 'project', now())`,
    );
    const insert = (body: string, assetIds: string[], deleted = false) =>
      outcome(
        db.execute(
          sql`insert into messages (id, project_id, channel_id, author_id, body, mentions,
                asset_ids, via, created_at, deleted_at, deleted_by)
              values (${randomUUID()}, ${projectId}, ${channelId}, ${userId}, ${body}, '{}',
                ${`{${assetIds.join(',')}}`}::uuid[], 'web', now(),
                ${deleted ? new Date().toISOString() : null}, ${deleted ? userId : null})`,
        ),
      );

    expect(await insert('', [randomUUID()])).toBe('ok');
    expect(await insert('Cut 2', [randomUUID()])).toBe('ok');
    expect(await insert('', [], true)).toBe('ok');
    // 23514: check_violation.
    expect(await insert('', [])).toBe('23514');
    expect(await insert('', [randomUUID()], true)).toBe('23514');
  });

  it('keeps the key of every file that goes, however it goes', async () => {
    const { db } = testDatabase.database;
    const { userId, projectId } = await setting();
    const keys = [randomUUID(), randomUUID()];
    for (const key of keys) {
      await db.execute(
        sql`insert into assets (id, project_id, kind, status, title, file_name, media_type, size,
              storage_key, added_by, via, created_at, added_at)
            values (${randomUUID()}, ${projectId}, 'file', 'ready', 'Cover', 'cover.png',
              'image/png', 10, ${key}, ${userId}, 'web', now(), now())`,
      );
    }
    await db.execute(sql`delete from assets where storage_key = ${keys[0]}`);
    // A key already waiting is kept once.
    await db.execute(sql`insert into discarded_objects values (${keys[1]}, now())`);
    await db.execute(sql`delete from projects where id = ${projectId}`);

    const discarded = await db.execute<{ key: string }>(sql`select key from discarded_objects`);
    expect(discarded.rows.map(({ key }) => key).sort()).toEqual([...keys].sort());
  });

  it('deletes assets and attachments with their project, task or asset through indexes', async () => {
    expect(
      await cascadesWithoutIndex(testDatabase.database, ['assets', 'task_attachments']),
    ).toEqual([]);
  });
});
