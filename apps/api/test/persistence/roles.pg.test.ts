import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { sqlStateOf } from '../../src/infra/db/errors.js';
import { PostgresProjectRepository } from '../../src/infra/db/project-repository.js';
import { PostgresRoleRepository } from '../../src/infra/db/role-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../../src/infra/db/user-repository.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { cascadesWithoutIndex } from '../support/schema.js';
import { roleContract } from './roles.contract.js';

const testDatabase = useTestDatabase();

async function harness() {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const unitOfWork = new PostgresUnitOfWork(db, silentLogger);
  return {
    roles: new PostgresRoleRepository(unitOfWork),
    projects: new PostgresProjectRepository(unitOfWork),
    users: new PostgresUserRepository(unitOfWork),
  };
}

roleContract('postgres', harness);

describe('roles in Postgres', () => {
  it('refuse rows that break their rules', async () => {
    const { users, projects } = await harness();
    const { db } = testDatabase.database;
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
      status: 'forming',
      activatedAt: null,
      completedAt: null,
      cancelledAt: null,
      createdBy: userId,
      createdAt: at,
      updatedAt: at,
      version: 1,
    });

    const row = {
      projectId,
      title: 'Runner',
      payKind: 'credit',
      payBps: null as number | null,
      payCents: null as number | null,
      payCurrency: null as string | null,
      slots: 1,
      adultsOnly: false,
      inPerson: false,
      location: null as string | null,
      questions: [] as string[],
      status: 'open',
      position: 'i',
    };
    const insert = (overrides: Partial<typeof row>) => {
      const values = { ...row, ...overrides };
      const questions = `{${values.questions.map((question) => `"${question}"`).join(',')}}`;
      return db
        .execute(
          sql`insert into roles (id, project_id, title, pay_kind, pay_bps, pay_cents, pay_currency,
                slots, adults_only, in_person, location, questions, video_required, status,
                position, created_at, updated_at)
              values (${randomUUID()}, ${values.projectId}, ${values.title}, ${values.payKind},
                ${values.payBps}, ${values.payCents}, ${values.payCurrency}, ${values.slots},
                ${values.adultsOnly}, ${values.inPerson}, ${values.location},
                ${questions}::text[], true, ${values.status}, ${values.position},
                ${at.toISOString()}::timestamptz, ${at.toISOString()}::timestamptz)`,
        )
        .then(
          () => 'ok',
          (error: unknown) => sqlStateOf(error),
        );
    };
    const share = { payKind: 'share', payBps: 500, adultsOnly: true };
    const fixed = { payKind: 'fixed', payCents: 20_000, payCurrency: 'usd', adultsOnly: true };

    expect(await insert({})).toBe('ok');
    expect(await insert({ ...share, payBps: 10_000, slots: 20 })).toBe('ok');
    expect(await insert({ ...fixed, payCents: 1_000_000_000_000, payCurrency: 'aud' })).toBe('ok');
    expect(await insert({ inPerson: true, location: 'Leeds', adultsOnly: true })).toBe('ok');
    expect(await insert({ questions: ['a', 'b', 'c', 'd', 'e'], status: 'closed' })).toBe('ok');
    // 23514: check_violation. Pay that does not match its kind, or is out of range:
    expect(await insert({ ...share, payBps: null })).toBe('23514');
    expect(await insert({ ...share, payBps: 0 })).toBe('23514');
    expect(await insert({ ...share, payBps: 10_001 })).toBe('23514');
    expect(await insert({ ...share, payCents: 100 })).toBe('23514');
    expect(await insert({ ...fixed, payCents: null })).toBe('23514');
    expect(await insert({ ...fixed, payCents: 0 })).toBe('23514');
    expect(await insert({ ...fixed, payCents: 1_000_000_000_001 })).toBe('23514');
    expect(await insert({ ...fixed, payCurrency: 'jpy' })).toBe('23514');
    expect(await insert({ ...fixed, payCurrency: null })).toBe('23514');
    expect(await insert({ ...fixed, payBps: 100 })).toBe('23514');
    expect(await insert({ payBps: 100 })).toBe('23514');
    expect(await insert({ payKind: 'equity', adultsOnly: true })).toBe('23514');
    // A paid or in-person role open to everyone, or in person nowhere:
    expect(await insert({ ...share, adultsOnly: false })).toBe('23514');
    expect(await insert({ ...fixed, adultsOnly: false })).toBe('23514');
    expect(await insert({ inPerson: true, location: 'Leeds' })).toBe('23514');
    expect(await insert({ inPerson: true, adultsOnly: true })).toBe('23514');
    // The rest of a role's limits:
    expect(await insert({ slots: 0 })).toBe('23514');
    expect(await insert({ slots: 21 })).toBe('23514');
    expect(await insert({ questions: ['a', 'b', 'c', 'd', 'e', 'f'] })).toBe('23514');
    expect(await insert({ status: 'archived' })).toBe('23514');
    expect(await insert({ title: '' })).toBe('23514');
    expect(await insert({ position: '' })).toBe('23514');
    expect(await insert({ position: 'i0' })).toBe('23514');
    expect(await insert({ position: 'I' })).toBe('23514');
    // 23503: foreign_key_violation, for a project that does not exist.
    expect(await insert({ projectId: randomUUID() })).toBe('23503');

    expect(await cascadesWithoutIndex(testDatabase.database, ['roles'])).toEqual([]);
  });
});
