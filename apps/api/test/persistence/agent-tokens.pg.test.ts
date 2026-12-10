import { randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { base32 } from '../../src/domain/agent-tokens.js';
import { PostgresAgentTokenRepository } from '../../src/infra/db/agent-token-repository.js';
import { sqlStateOf } from '../../src/infra/db/errors.js';
import { PostgresProjectRepository } from '../../src/infra/db/project-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../../src/infra/db/user-repository.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { cascadesWithoutIndex } from '../support/schema.js';
import { agentTokenContract } from './agent-tokens.contract.js';

const testDatabase = useTestDatabase();

async function harness() {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const uow = new PostgresUnitOfWork(db, silentLogger);
  return {
    users: new PostgresUserRepository(uow),
    projects: new PostgresProjectRepository(uow),
    agentTokens: new PostgresAgentTokenRepository(uow),
    unitOfWork: uow,
  };
}

agentTokenContract('postgres', harness);

describe('agent tokens in Postgres', () => {
  it('refuses rows that break its rules', async () => {
    const { users } = await harness();
    const { db } = testDatabase.database;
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
      createdAt: new Date('2026-03-01T09:00:00.000Z'),
    });
    const row = {
      user: userId,
      name: 'Studio MacBook',
      project: null as string | null,
      prefix: '',
      hash: '',
      expiresAt: null as string | null,
    };
    const insert = (overrides: Partial<typeof row>) => {
      const values = {
        ...row,
        prefix: base32(randomBytes(5)),
        hash: randomBytes(32).toString('hex'),
        ...overrides,
      };
      return db
        .execute(
          sql`insert into agent_tokens (id, user_id, name, project_id, prefix, secret_hash,
                created_at, expires_at)
              values (${randomUUID()}, ${values.user}, ${values.name}, ${values.project},
                ${values.prefix}, ${values.hash}, '2026-03-01T09:00:00Z',
                ${values.expiresAt}::timestamptz)`,
        )
        .then(
          () => 'ok',
          (error: unknown) => sqlStateOf(error),
        );
    };

    expect(await insert({})).toBe('ok');
    // 23514: check_violation.
    expect(await insert({ prefix: 'ABCD2345' })).toBe('23514');
    expect(await insert({ prefix: 'abcd234' })).toBe('23514');
    expect(await insert({ hash: 'not a hash' })).toBe('23514');
    expect(await insert({ hash: randomBytes(32).toString('base64') })).toBe('23514');
    expect(await insert({ name: '' })).toBe('23514');
    expect(await insert({ name: 'x'.repeat(61) })).toBe('23514');
    expect(await insert({ expiresAt: '2026-03-01T09:00:00Z' })).toBe('23514');
    // 23505: unique_violation, for a prefix that is taken.
    const prefix = base32(randomBytes(5));
    expect(await insert({ prefix })).toBe('ok');
    expect(await insert({ prefix })).toBe('23505');
    // 23503: foreign_key_violation, for a person or a project that does not exist.
    expect(await insert({ user: randomUUID() })).toBe('23503');
    expect(await insert({ project: randomUUID() })).toBe('23503');
  });

  it('goes with its person or project through indexes', async () => {
    expect(await cascadesWithoutIndex(testDatabase.database, ['agent_tokens'])).toEqual([]);
  });
});
