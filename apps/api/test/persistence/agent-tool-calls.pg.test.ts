import { randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { base32 } from '../../src/domain/agent-tokens.js';
import { PostgresAgentTokenRepository } from '../../src/infra/db/agent-token-repository.js';
import { PostgresAgentToolCallRepository } from '../../src/infra/db/agent-tool-call-repository.js';
import { sqlStateOf } from '../../src/infra/db/errors.js';
import { PostgresProjectRepository } from '../../src/infra/db/project-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../../src/infra/db/user-repository.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { cascadesWithoutIndex } from '../support/schema.js';
import { agentToolCallContract } from './agent-tool-calls.contract.js';

const testDatabase = useTestDatabase();

async function harness() {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const uow = new PostgresUnitOfWork(db, silentLogger);
  return {
    users: new PostgresUserRepository(uow),
    projects: new PostgresProjectRepository(uow),
    agentTokens: new PostgresAgentTokenRepository(uow),
    agentToolCalls: new PostgresAgentToolCallRepository(uow),
  };
}

agentToolCallContract('postgres', harness);

describe('agent tool calls in Postgres', () => {
  it('refuses rows that break its rules', async () => {
    const { users, agentTokens } = await harness();
    const { db } = testDatabase.database;
    const userId = randomUUID();
    const at = new Date('2026-03-01T09:00:00.000Z');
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
    const tokenId = randomUUID();
    await agentTokens.insert({
      id: tokenId,
      userId,
      name: 'Studio MacBook',
      projectId: null,
      prefix: base32(randomBytes(5)),
      secretHash: randomBytes(32).toString('hex'),
      createdAt: at,
      expiresAt: null,
      lastUsedAt: null,
      revokedAt: null,
    });
    const row = {
      token: tokenId,
      user: userId,
      tool: 'list_projects',
      outcome: 'ok',
      errorCode: null as string | null,
      durationMs: 5,
    };
    const insert = (overrides: Partial<typeof row>) => {
      const values = { ...row, ...overrides };
      return db
        .execute(
          sql`insert into agent_tool_calls (id, token_id, user_id, tool, outcome, error_code,
                duration_ms, created_at)
              values (${randomUUID()}, ${values.token}, ${values.user}, ${values.tool},
                ${values.outcome}, ${values.errorCode}, ${values.durationMs},
                '2026-03-01T09:00:00Z')`,
        )
        .then(
          () => 'ok',
          (error: unknown) => sqlStateOf(error),
        );
    };

    expect(await insert({})).toBe('ok');
    expect(await insert({ outcome: 'error', errorCode: 'project_not_found' })).toBe('ok');
    // 23514: check_violation.
    expect(await insert({ tool: 'List_Projects' })).toBe('23514');
    expect(await insert({ tool: 'list-projects' })).toBe('23514');
    expect(await insert({ outcome: 'maybe' })).toBe('23514');
    expect(await insert({ outcome: 'error' })).toBe('23514');
    expect(await insert({ errorCode: 'project_not_found' })).toBe('23514');
    expect(await insert({ durationMs: -1 })).toBe('23514');
    // 23503: foreign_key_violation, for a token or a person that does not exist.
    expect(await insert({ token: randomUUID() })).toBe('23503');
    expect(await insert({ user: randomUUID() })).toBe('23503');
  });

  it('goes with its token through an index', async () => {
    expect(await cascadesWithoutIndex(testDatabase.database, ['agent_tool_calls'])).toEqual([]);
  });
});
