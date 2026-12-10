import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { PostgresAgreementRepository } from '../../src/infra/db/agreement-repository.js';
import { sqlStateOf } from '../../src/infra/db/errors.js';
import { PostgresProjectRepository } from '../../src/infra/db/project-repository.js';
import { PostgresTermsRepository } from '../../src/infra/db/terms-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../../src/infra/db/user-repository.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { defaultMoneyTerms } from '../../src/testing/terms.js';
import { agreementsContract } from './agreements.contract.js';

const testDatabase = useTestDatabase();

async function harness() {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const uow = new PostgresUnitOfWork(db, silentLogger);
  return {
    uow,
    users: new PostgresUserRepository(uow),
    projects: new PostgresProjectRepository(uow),
    terms: new PostgresTermsRepository(uow),
    agreements: new PostgresAgreementRepository(uow),
  };
}

agreementsContract('postgres', harness);

describe('agreements in Postgres', () => {
  it('refuses to change a stored agreement or any of its parts', async () => {
    const { uow, users, projects, terms, agreements } = await harness();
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
      title: 'Solo',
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
    const agreed = {
      startDate: null,
      endDate: null,
      notes: 'Mine alone.',
      deliverables: [{ key: 'k', userId, description: 'A film', quantity: 1, dueDate: null }],
      split: [{ userId, kind: 'share' as const, bps: 10_000 }],
      ...defaultMoneyTerms(userId),
    };
    const proposalId = randomUUID();
    await uow.run(async () => {
      await terms.insert({
        id: proposalId,
        projectId,
        version: 1,
        parentVersion: null,
        proposedBy: userId,
        status: 'accepted',
        ...agreed,
        acceptances: [{ userId, acceptedAt: at }],
        createdAt: at,
        closedAt: at,
      });
      await agreements.insert({
        id: randomUUID(),
        projectId,
        version: 1,
        proposalId,
        proposalVersion: 1,
        effectiveFrom: at,
        ...agreed,
        acceptedBy: [{ userId, acceptedAt: at }],
      });
    });

    const { db } = testDatabase.database;
    for (const statement of [
      sql`update agreements set notes = 'changed'`,
      sql`update agreement_deliverables set quantity = 9`,
      sql`update agreement_split_lines set bps = bps`,
      sql`update agreement_sources set label = label`,
      sql`update agreement_acceptances set accepted_at = now()`,
    ]) {
      const error = await db.execute(statement).then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(sqlStateOf(error)).toBe('23001');
    }
    // Deleting the project still takes its agreement with it.
    await projects.delete(projectId);
    expect(await agreements.current(projectId)).toBeNull();
  });
});
