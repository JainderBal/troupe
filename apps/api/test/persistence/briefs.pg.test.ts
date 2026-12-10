import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { PostgresBriefRepository } from '../../src/infra/db/brief-repository.js';
import { sqlStateOf } from '../../src/infra/db/errors.js';
import { PostgresProjectRepository } from '../../src/infra/db/project-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../../src/infra/db/user-repository.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { cascadesWithoutIndex } from '../support/schema.js';
import { briefContract } from './briefs.contract.js';

const testDatabase = useTestDatabase();

async function harness() {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const unitOfWork = new PostgresUnitOfWork(db, silentLogger);
  return {
    briefs: new PostgresBriefRepository(unitOfWork),
    projects: new PostgresProjectRepository(unitOfWork),
    users: new PostgresUserRepository(unitOfWork),
  };
}

briefContract('postgres', harness);

describe('briefs in Postgres', () => {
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
      status: 'active',
      activatedAt: at,
      completedAt: null,
      cancelledAt: null,
      createdBy: userId,
      createdAt: at,
      updatedAt: at,
      version: 1,
    });

    const row = {
      kind: 'on_demand',
      day: '2026-03-01',
      since: '2026-03-01T08:00:00Z',
      summary: 'Nothing moved.',
      writer: 'template',
      model: null as string | null,
      requestedBy: userId as string | null,
    };
    const insert = (overrides: Partial<typeof row>) => {
      const values = { ...row, ...overrides };
      return db
        .execute(
          sql`insert into briefs (id, project_id, kind, day, since, facts, summary, writer, model,
                requested_by, created_at)
              values (${randomUUID()}, ${projectId}, ${values.kind}, ${values.day}::date,
                ${values.since}::timestamptz, '{}'::jsonb, ${values.summary}, ${values.writer},
                ${values.model}, ${values.requestedBy}, ${at.toISOString()}::timestamptz)`,
        )
        .then(
          () => 'ok',
          (error: unknown) => sqlStateOf(error),
        );
    };

    expect(await insert({})).toBe('ok');
    expect(await insert({ writer: 'claude', model: 'claude-opus-5-5' })).toBe('ok');
    expect(await insert({ kind: 'daily', requestedBy: null })).toBe('ok');
    // 23505: unique_violation, for a second daily brief on the same day.
    expect(await insert({ kind: 'daily', requestedBy: null })).toBe('23505');
    // 23514: check_violation.
    expect(await insert({ kind: 'weekly' })).toBe('23514');
    expect(await insert({ kind: 'daily', day: '2026-03-02' })).toBe('23514');
    expect(await insert({ requestedBy: null })).toBe('23514');
    expect(await insert({ writer: 'claude' })).toBe('23514');
    expect(await insert({ writer: 'claude', model: '' })).toBe('23514');
    expect(await insert({ model: 'claude-opus-5-5' })).toBe('23514');
    expect(await insert({ writer: 'gpt', model: 'x' })).toBe('23514');
    expect(await insert({ summary: '' })).toBe('23514');
    expect(await insert({ since: '2026-03-01T09:00:01Z' })).toBe('23514');
    // 23503: foreign_key_violation, for someone who does not exist.
    expect(await insert({ requestedBy: randomUUID() })).toBe('23503');

    expect(await cascadesWithoutIndex(testDatabase.database, ['briefs'])).toEqual([]);
  });
});
