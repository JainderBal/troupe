import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { sqlStateOf } from '../../src/infra/db/errors.js';
import {
  PostgresMembershipRepository,
  PostgresProjectRepository,
} from '../../src/infra/db/project-repository.js';
import { PostgresRoleRepository } from '../../src/infra/db/role-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../../src/infra/db/user-repository.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { projectContract } from './projects.contract.js';

const testDatabase = useTestDatabase();

projectContract('postgres', async () => {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const uow = new PostgresUnitOfWork(db, silentLogger);
  return {
    uow,
    users: new PostgresUserRepository(uow),
    projects: new PostgresProjectRepository(uow),
    memberships: new PostgresMembershipRepository(uow),
    roles: new PostgresRoleRepository(uow),
  };
});

describe('projects in Postgres', () => {
  it('keeps a member an owner, a member or joining (#94)', async () => {
    const { db } = testDatabase.database;
    const userId = randomUUID();
    await db.execute(
      sql`insert into users (id, clerk_user_id, display_name, timezone, created_at, updated_at)
          values (${userId}, ${`user_${userId}`}, 'Creator', 'UTC', now(), now())`,
    );
    const projectId = randomUUID();
    await db.execute(
      sql`insert into projects (id, title, timezone, status, created_by, created_at, updated_at)
          values (${projectId}, 'Tiers', 'UTC', 'forming', ${userId}, now(), now())`,
    );
    await db.execute(
      sql`insert into project_members (id, project_id, user_id, role, ref_code, joined_at)
          values (${randomUUID()}, ${projectId}, ${userId}, 'owner', 'TIERS222', now())`,
    );
    const set = (role: string) =>
      db
        .execute(sql`update project_members set role = ${role} where project_id = ${projectId}`)
        .then(
          () => 'ok',
          (error: unknown) => sqlStateOf(error),
        );

    // 23514: check_violation.
    expect(await set('admin')).toBe('23514');
    expect(await set('joining')).toBe('ok');
    expect(await set('member')).toBe('ok');
  });

  it('keeps each status with exactly the lifecycle timestamps that lead to it', async () => {
    const { db } = testDatabase.database;
    const userId = randomUUID();
    await db.execute(
      sql`insert into users (id, clerk_user_id, display_name, timezone, created_at, updated_at)
          values (${userId}, ${`user_${userId}`}, 'Creator', 'UTC', now(), now())`,
    );
    const projectId = randomUUID();
    await db.execute(
      sql`insert into projects (id, title, timezone, status, created_by, created_at, updated_at)
          values (${projectId}, 'Lifecycle', 'UTC', 'forming', ${userId}, now(), now())`,
    );
    const set = (status: string, activated: boolean, completed: boolean) =>
      db
        .execute(
          sql`update projects set status = ${status},
                activated_at = ${activated ? sql`now()` : null},
                completed_at = ${completed ? sql`now()` : null}
              where id = ${projectId}`,
        )
        .then(
          () => 'ok',
          (error: unknown) => sqlStateOf(error),
        );

    // 23514: check_violation.
    expect(await set('active', false, false)).toBe('23514');
    expect(await set('forming', true, false)).toBe('23514');
    expect(await set('done', true, false)).toBe('23514');
    expect(await set('done', false, true)).toBe('23514');
    expect(await set('active', true, true)).toBe('23514');
    expect(await set('active', true, false)).toBe('ok');
    expect(await set('done', true, true)).toBe('ok');
  });

  it('keeps each page status with exactly its link and times, and no two pages one link', async () => {
    const { db } = testDatabase.database;
    const userId = randomUUID();
    await db.execute(
      sql`insert into users (id, clerk_user_id, display_name, timezone, created_at, updated_at)
          values (${userId}, ${`user_${userId}`}, 'Creator', 'UTC', now(), now())`,
    );
    const [first, second] = [randomUUID(), randomUUID()];
    for (const projectId of [first, second]) {
      await db.execute(
        sql`insert into projects (id, title, timezone, status, created_by, created_at, updated_at)
            values (${projectId}, 'Page', 'UTC', 'forming', ${userId}, now(), now())`,
      );
    }
    const set = (
      projectId: string,
      status: string,
      token: string | null,
      opened: boolean,
      closed: boolean,
    ) =>
      db
        .execute(
          sql`update projects set page_status = ${status}, page_token = ${token},
                page_opened_at = ${opened ? sql`now()` : null},
                page_closed_at = ${closed ? sql`now()` : null}
              where id = ${projectId}`,
        )
        .then(
          () => 'ok',
          (error: unknown) => sqlStateOf(error),
        );

    // 23514: check_violation.
    expect(await set(first, 'draft', 'token-one', false, false)).toBe('23514');
    expect(await set(first, 'draft', null, true, false)).toBe('23514');
    expect(await set(first, 'open', null, true, false)).toBe('23514');
    expect(await set(first, 'open', 'token-one', false, false)).toBe('23514');
    expect(await set(first, 'open', 'token-one', true, true)).toBe('23514');
    expect(await set(first, 'closed', 'token-one', true, false)).toBe('23514');
    expect(await set(first, 'public', 'token-one', true, false)).toBe('23514');
    expect(await set(first, 'open', 'token-one', true, false)).toBe('ok');
    expect(await set(first, 'closed', 'token-one', true, true)).toBe('ok');
    // 23505: unique_violation.
    expect(await set(second, 'open', 'token-one', true, false)).toBe('23505');
    expect(await set(second, 'open', 'token-two', true, false)).toBe('ok');
  });
});
