import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { sqlStateOf } from '../../src/infra/db/errors.js';
import { PostgresPageVisitRepository } from '../../src/infra/db/page-visit-repository.js';
import {
  PostgresMembershipRepository,
  PostgresProjectRepository,
} from '../../src/infra/db/project-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../../src/infra/db/user-repository.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { cascadesWithoutIndex } from '../support/schema.js';
import { pageVisitContract } from './page-visits.contract.js';

const testDatabase = useTestDatabase();

async function harness() {
  const { db } = testDatabase.database;
  await db.execute('truncate users, page_visit_salts cascade');
  const unitOfWork = new PostgresUnitOfWork(db, silentLogger);
  return {
    visits: new PostgresPageVisitRepository(unitOfWork),
    unitOfWork,
    projects: new PostgresProjectRepository(unitOfWork),
    memberships: new PostgresMembershipRepository(unitOfWork),
    users: new PostgresUserRepository(unitOfWork),
  };
}

pageVisitContract('postgres', harness);

describe('page visits in Postgres', () => {
  it('refuse a count that is not one or more, or a project or member that does not exist', async () => {
    const { users, projects } = await harness();
    const { db } = testDatabase.database;
    const at = new Date('2026-12-01T18:00:00.000Z');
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
      title: 'Visits',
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

    const refused = async (statement: ReturnType<typeof sql>): Promise<string | undefined> => {
      try {
        await db.execute(statement);
        return undefined;
      } catch (error) {
        return sqlStateOf(error);
      }
    };
    expect(
      await refused(sql`
        insert into page_visits (project_id, day, member_id, visits)
        values (${projectId}, '2026-12-01', null, 0)`),
    ).toBe('23514');
    expect(
      await refused(sql`
        insert into page_visits (project_id, day, member_id, visits)
        values (${projectId}, '2026-12-01', ${randomUUID()}, 1)`),
    ).toBe('23503');
    expect(
      await refused(sql`
        insert into page_visitors (project_id, visitor_key, counted_at)
        values (${randomUUID()}, 'k', ${at})`),
    ).toBe('23503');
  });

  it('can delete a project or a member without scanning for their visits', async () => {
    expect(
      await cascadesWithoutIndex(testDatabase.database, ['page_visits', 'page_visitors']),
    ).toEqual([]);
  });
});
