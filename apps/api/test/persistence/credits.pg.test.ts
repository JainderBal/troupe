import { randomUUID } from 'node:crypto';
import { type SQL, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { PostgresCreditRepository } from '../../src/infra/db/credit-repository.js';
import { sqlStateOf } from '../../src/infra/db/errors.js';
import { PostgresProjectRepository } from '../../src/infra/db/project-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../../src/infra/db/user-repository.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { cascadesWithoutIndex } from '../support/schema.js';
import { creditContract } from './credits.contract.js';

const testDatabase = useTestDatabase();

async function harness() {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const unitOfWork = new PostgresUnitOfWork(db, silentLogger);
  return {
    credits: new PostgresCreditRepository(unitOfWork),
    unitOfWork,
    projects: new PostgresProjectRepository(unitOfWork),
    users: new PostgresUserRepository(unitOfWork),
  };
}

creditContract('postgres', harness);

describe('credits in Postgres', () => {
  const at = new Date('2027-03-02T10:00:00.000Z');

  async function refused(query: SQL): Promise<string | undefined> {
    try {
      await testDatabase.database.db.execute(query);
      return undefined;
    } catch (error) {
      return sqlStateOf(error);
    }
  }

  /** Grace, alone, and a done project of hers. */
  async function project(): Promise<{ grace: string; projectId: string }> {
    const { users, projects, unitOfWork } = await harness();
    const grace = randomUUID();
    await users.provision({
      id: grace,
      clerkUserId: `user_${grace}`,
      email: null,
      emailVerified: false,
      displayName: 'Grace',
      avatarUrl: null,
      timezone: 'UTC',
      clerkUpdatedAt: null,
      createdAt: at,
    });
    const projectId = randomUUID();
    await unitOfWork.run(() =>
      projects.insert({
        id: projectId,
        title: 'Night Market',
        description: 'A short film.',
        pitchVideoUrl: null,
        plan: null,
        pageStatus: 'draft',
        pageToken: null,
        pageOpenedAt: null,
        pageClosedAt: null,
        timezone: 'UTC',
        status: 'done',
        activatedAt: at,
        completedAt: at,
        cancelledAt: null,
        createdBy: grace,
        createdAt: at,
        updatedAt: at,
        version: 1,
      }),
    );
    return { grace, projectId };
  }

  interface Row {
    readonly userId?: string;
    readonly projectTitle?: string;
    readonly roleTitle?: string;
    readonly refCode?: string;
    readonly updatedAt?: Date;
  }

  function insert(projectId: string, grace: string, row: Row = {}): SQL {
    return sql`
      insert into credits
        (id, user_id, project_id, project_title, role_title, released_on, ref_code, hidden,
         created_at, updated_at)
      values (${randomUUID()}, ${row.userId ?? grace}, ${projectId},
              ${row.projectTitle ?? 'Night Market'}, ${row.roleTitle ?? 'Editor'}, '2027-03-01',
              ${row.refCode ?? 'GRC23456'}, false, ${at}, ${row.updatedAt ?? at})`;
  }

  it('refuse a credit outside the rules, keep one per person and project, and go with it', async () => {
    const { grace, projectId } = await project();

    for (const broken of [
      { projectTitle: '' },
      { projectTitle: 'x'.repeat(121) },
      { roleTitle: '' },
      { roleTitle: 'x'.repeat(81) },
      { refCode: 'grc23456' },
      { refCode: 'GRC2345' },
      // Ref codes leave out the letters and digits that read alike.
      { refCode: 'GRC2345O' },
      { refCode: 'GRC2345I' },
      { refCode: 'GRC23451' },
      { updatedAt: new Date(at.getTime() - 1) },
    ] satisfies Row[]) {
      expect(await refused(insert(projectId, grace, broken)), JSON.stringify(broken)).toBe('23514');
    }
    expect(await refused(insert(projectId, grace, { userId: randomUUID() }))).toBe('23503');
    expect(
      await refused(
        insert(projectId, grace, {
          projectTitle: 'x'.repeat(120),
          roleTitle: 'x'.repeat(80),
          refCode: 'ZZZZ9999',
        }),
      ),
    ).toBeUndefined();
    expect(await refused(insert(projectId, grace))).toBe('23505');

    // People are anonymized, never deleted, so a person with credits can't be deleted outright.
    const { db } = testDatabase.database;
    const ada = randomUUID();
    await db.execute(sql`
      insert into users (id, clerk_user_id, display_name, timezone, created_at, updated_at)
      values (${ada}, ${`user_${ada}`}, 'Ada', 'UTC', ${at}, ${at})`);
    expect(await refused(insert(projectId, grace, { userId: ada }))).toBeUndefined();
    expect(await refused(sql`delete from users where id = ${ada}`)).toBe('23503');

    await db.execute(sql`delete from projects where id = ${projectId}`);
    const left = await db.execute(sql`select count(*)::int as credits from credits`);
    expect(left.rows).toEqual([{ credits: 0 }]);
    expect(await cascadesWithoutIndex(testDatabase.database, ['credits'])).toEqual([]);
  });
});
