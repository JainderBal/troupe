import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { sqlStateOf } from '../../src/infra/db/errors.js';
import {
  PostgresMembershipRepository,
  PostgresProjectRepository,
} from '../../src/infra/db/project-repository.js';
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
  };
});

describe('projects in Postgres', () => {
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
});
