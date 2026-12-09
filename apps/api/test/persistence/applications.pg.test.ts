import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { PostgresApplicationRepository } from '../../src/infra/db/application-repository.js';
import { PostgresAssetRepository } from '../../src/infra/db/asset-repository.js';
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
import { cascadesWithoutIndex } from '../support/schema.js';
import { applicationContract } from './applications.contract.js';

const testDatabase = useTestDatabase();

async function harness() {
  const { db } = testDatabase.database;
  await db.execute('truncate users, discarded_objects cascade');
  const unitOfWork = new PostgresUnitOfWork(db, silentLogger);
  return {
    applications: new PostgresApplicationRepository(unitOfWork),
    assets: new PostgresAssetRepository(unitOfWork),
    projects: new PostgresProjectRepository(unitOfWork),
    memberships: new PostgresMembershipRepository(unitOfWork),
    roles: new PostgresRoleRepository(unitOfWork),
    users: new PostgresUserRepository(unitOfWork),
  };
}

applicationContract('postgres', harness);

describe('applications in Postgres', () => {
  it('refuse rows that break their rules', async () => {
    const { users, projects, roles } = await harness();
    const { db } = testDatabase.database;
    const at = new Date('2026-12-01T18:00:00.000Z');
    const person = async () => {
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
      return userId;
    };
    const owner = await person();
    const projectId = randomUUID();
    await projects.insert({
      id: projectId,
      title: 'Rules',
      description: null,
      pitchVideoUrl: null,
      plan: null,
      pageStatus: 'open',
      pageToken: 'r'.repeat(22),
      pageOpenedAt: at,
      pageClosedAt: null,
      timezone: 'UTC',
      status: 'forming',
      activatedAt: null,
      completedAt: null,
      createdBy: owner,
      createdAt: at,
      updatedAt: at,
      version: 1,
    });
    const roleId = randomUUID();
    await roles.insert({
      id: roleId,
      projectId,
      title: 'Editor',
      description: null,
      pay: { kind: 'credit' },
      slots: 1,
      adultsOnly: false,
      inPerson: false,
      location: null,
      questions: [],
      videoRequired: false,
      status: 'open',
      position: 'i',
      createdAt: at,
      updatedAt: at,
      version: 1,
    });

    const decided = {
      decidedAt: at.toISOString() as string | null,
      decidedBy: owner as string | null,
    };
    const row = {
      roleId,
      answers: [] as string[],
      sampleLinks: [] as string[],
      referredBy: null as string | null,
      status: 'open',
      declineMessage: null as string | null,
      decidedAt: null as string | null,
      decidedBy: null as string | null,
    };
    const insert = async (overrides: Partial<typeof row> = {}) => {
      const values = { ...row, ...overrides };
      const array = (items: string[]) => `{${items.map((item) => `"${item}"`).join(',')}}`;
      // A new applicant each time, so that only the rule under test can refuse it.
      const applicantId = await person();
      return db
        .execute(
          sql`insert into applications (id, project_id, role_id, applicant_id, video_url, answers,
                sample_links, adult_confirmed_at, referred_by, status, decline_message,
                decided_at, decided_by, created_at, updated_at)
              values (${randomUUID()}, ${projectId}, ${values.roleId}, ${applicantId}, null,
                ${array(values.answers)}::text[], ${array(values.sampleLinks)}::text[], null,
                ${values.referredBy}, ${values.status}, ${values.declineMessage},
                ${values.decidedAt}, ${values.decidedBy}, ${at.toISOString()}::timestamptz,
                ${at.toISOString()}::timestamptz)`,
        )
        .then(
          () => 'ok',
          (error: unknown) => sqlStateOf(error),
        );
    };
    const five = ['a', 'b', 'c', 'd', 'e'];

    expect(await insert()).toBe('ok');
    expect(await insert({ answers: five, sampleLinks: five })).toBe('ok');
    expect(await insert({ status: 'accepted', ...decided })).toBe('ok');
    expect(await insert({ status: 'withdrawn', ...decided })).toBe('ok');
    expect(await insert({ status: 'declined', ...decided })).toBe('ok');
    expect(await insert({ status: 'declined', ...decided, declineMessage: 'Thanks!' })).toBe('ok');
    // 23514: check_violation. A status that isn't one, a decision on an open application or none
    // on a closed one, a message to anyone but the declined, and too many answers or links:
    expect(await insert({ status: 'pending' })).toBe('23514');
    expect(await insert({ decidedAt: at.toISOString() })).toBe('23514');
    expect(await insert({ decidedBy: owner })).toBe('23514');
    expect(await insert({ status: 'declined' })).toBe('23514');
    expect(await insert({ status: 'declined', decidedAt: at.toISOString() })).toBe('23514');
    expect(await insert({ status: 'accepted', decidedBy: owner })).toBe('23514');
    expect(await insert({ declineMessage: 'Thanks!' })).toBe('23514');
    expect(await insert({ status: 'withdrawn', ...decided, declineMessage: 'Thanks!' })).toBe(
      '23514',
    );
    expect(await insert({ answers: [...five, 'f'] })).toBe('23514');
    expect(await insert({ sampleLinks: [...five, 'f'] })).toBe('23514');
    // 23503: foreign_key_violation, for a role or referring member that does not exist.
    expect(await insert({ roleId: randomUUID() })).toBe('23503');
    expect(await insert({ referredBy: randomUUID() })).toBe('23503');
  });

  it('go with their project, role or referrer through indexes, their files likewise', async () => {
    expect(await cascadesWithoutIndex(testDatabase.database, ['applications', 'assets'])).toEqual(
      [],
    );
  });
});
