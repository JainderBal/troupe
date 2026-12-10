import { randomUUID } from 'node:crypto';
import { type SQL, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  PostgresCancelRequestRepository,
  PostgresShipByWarningRepository,
} from '../../src/infra/db/cancel-request-repository.js';
import { sqlStateOf } from '../../src/infra/db/errors.js';
import { PostgresProjectRepository } from '../../src/infra/db/project-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../../src/infra/db/user-repository.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { cascadesWithoutIndex } from '../support/schema.js';
import { cancelRequestContract } from './cancel-requests.contract.js';

const testDatabase = useTestDatabase();

async function harness() {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const unitOfWork = new PostgresUnitOfWork(db, silentLogger);
  return {
    cancelRequests: new PostgresCancelRequestRepository(unitOfWork),
    warnings: new PostgresShipByWarningRepository(unitOfWork),
    unitOfWork,
    projects: new PostgresProjectRepository(unitOfWork),
    users: new PostgresUserRepository(unitOfWork),
  };
}

cancelRequestContract('postgres', harness);

describe('cancel requests in Postgres', () => {
  const at = new Date('2027-02-01T10:00:00.000Z');

  async function refused(query: SQL): Promise<string | undefined> {
    try {
      await testDatabase.database.db.execute(query);
      return undefined;
    } catch (error) {
      return sqlStateOf(error);
    }
  }

  /** Ada and Grace, and an active project of Ada's, in an empty database. */
  async function project() {
    const repositories = await harness();
    const { users, projects, unitOfWork } = repositories;
    const [ada, grace] = [randomUUID(), randomUUID()];
    for (const [userId, name] of [
      [ada, 'Ada'],
      [grace, 'Grace'],
    ] as const) {
      await users.provision({
        id: userId,
        clerkUserId: `user_${userId}`,
        email: null,
        emailVerified: false,
        displayName: name,
        avatarUrl: null,
        timezone: 'UTC',
        clerkUpdatedAt: null,
        createdAt: at,
      });
    }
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
        status: 'active',
        activatedAt: at,
        completedAt: null,
        cancelledAt: null,
        createdBy: ada,
        createdAt: at,
        updatedAt: at,
        version: 1,
      }),
    );
    return { ...repositories, ada, grace, projectId };
  }

  it('refuse a request or a warning outside the rules', async () => {
    const { ada, grace, projectId } = await project();
    const later = new Date(at.getTime() + 60_000);
    const request = ({
      reason = 'We stopped.',
      status = 'open',
      decidedBy = null as string | null,
      decidedAt = null as Date | null,
      lapseReason = null as string | null,
      updatedAt = at,
    } = {}) => sql`
      insert into cancel_requests
        (id, project_id, requested_by, reason, status, decided_by, decided_at, lapse_reason,
         created_at, updated_at, version)
      values (${randomUUID()}, ${projectId}, ${ada}, ${reason}, ${status}, ${decidedBy},
              ${decidedAt}, ${lapseReason}, ${at}, ${updatedAt}, 1)`;

    for (const broken of [
      { status: 'paused', decidedAt: later, decidedBy: grace },
      { reason: '' },
      { reason: 'x'.repeat(2_001) },
      // Open until someone ends it,
      { decidedAt: later },
      { decidedBy: grace },
      { status: 'declined', decidedBy: grace },
      { status: 'declined', decidedAt: later },
      // withdrawn only by who asked,
      { status: 'withdrawn', decidedBy: grace, decidedAt: later },
      // and lapsed by no one, saying why.
      { status: 'lapsed', decidedAt: later },
      { status: 'lapsed', decidedAt: later, decidedBy: grace, lapseReason: 'member_left' },
      { status: 'lapsed', decidedAt: later, lapseReason: 'bored' },
      { status: 'declined', decidedBy: grace, decidedAt: later, lapseReason: 'member_left' },
      { updatedAt: new Date(at.getTime() - 1) },
    ]) {
      expect(await refused(request(broken)), JSON.stringify(broken)).toBe('23514');
    }
    for (const ended of [
      { status: 'approved', decidedBy: grace, decidedAt: later },
      { status: 'declined', decidedBy: grace, decidedAt: later },
      { status: 'withdrawn', decidedBy: ada, decidedAt: later },
      { status: 'lapsed', decidedAt: later, lapseReason: 'project_cancelled' },
    ]) {
      expect(await refused(request(ended)), JSON.stringify(ended)).toBeUndefined();
    }
    expect(await refused(request({ reason: 'x'.repeat(2_000) }))).toBeUndefined();
    // One open request per project.
    expect(await refused(request())).toBe('23505');

    const warning = (days: number, shipBy = '2027-08-30') => sql`
      insert into ship_by_warnings (project_id, ship_by, days, sent_on, sent_at)
      values (${projectId}, ${shipBy}, ${days}, '2027-07-31', ${at})`;
    expect(await refused(warning(14))).toBe('23514');
    expect(await refused(warning(30))).toBeUndefined();
    expect(await refused(warning(30))).toBe('23505');
    expect(await refused(warning(30, '2027-09-29'))).toBeUndefined();

    expect(
      await cascadesWithoutIndex(testDatabase.database, [
        'cancel_requests',
        'cancel_approvals',
        'ship_by_warnings',
      ]),
    ).toEqual([]);
  });

  it('goes with its project, approvals and warnings too', async () => {
    const { cancelRequests, warnings, unitOfWork, ada, grace, projectId } = await project();
    const requestId = randomUUID();
    await unitOfWork.run(async () => {
      await cancelRequests.insert({
        id: requestId,
        projectId,
        requestedBy: ada,
        reason: 'We stopped.',
        status: 'open',
        approvals: [
          { userId: ada, at },
          { userId: grace, at },
        ],
        decidedBy: null,
        decidedAt: null,
        lapseReason: null,
        createdAt: at,
        updatedAt: at,
        version: 1,
      });
      await warnings.record(projectId, '2027-08-30', { days: 30, sentOn: '2027-07-31' }, at);
    });
    const { db } = testDatabase.database;
    const count = async (table: string) =>
      (await db.execute<{ n: number }>(sql.raw(`select count(*)::int as n from ${table}`))).rows[0]
        ?.n;
    expect(await count('cancel_approvals')).toBe(2);

    await db.execute(sql`delete from projects where id = ${projectId}`);
    for (const table of ['cancel_requests', 'cancel_approvals', 'ship_by_warnings']) {
      expect(await count(table), table).toBe(0);
    }
  });
});
