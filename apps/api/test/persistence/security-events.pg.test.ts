import { randomUUID } from 'node:crypto';
import { type SQL, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { sqlStateOf } from '../../src/infra/db/errors.js';
import { PostgresSecurityEventRepository } from '../../src/infra/db/security-event-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../../src/infra/db/user-repository.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { securityEventContract } from './security-events.contract.js';

const testDatabase = useTestDatabase();

async function harness() {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const unitOfWork = new PostgresUnitOfWork(db, silentLogger);
  return {
    securityEvents: new PostgresSecurityEventRepository(unitOfWork),
    unitOfWork,
    users: new PostgresUserRepository(unitOfWork),
  };
}

securityEventContract('postgres', harness);

describe('security events in Postgres', () => {
  const at = new Date('2027-03-02T10:00:00.000Z');

  async function refused(query: SQL): Promise<string | undefined> {
    try {
      await testDatabase.database.db.execute(query);
      return undefined;
    } catch (error) {
      return sqlStateOf(error);
    }
  }

  async function person(name: string): Promise<string> {
    const userId = randomUUID();
    await testDatabase.database.db.execute(sql`
      insert into users (id, clerk_user_id, display_name, timezone, created_at, updated_at)
      values (${userId}, ${`user_${userId}`}, ${name}, 'UTC', ${at}, ${at})`);
    return userId;
  }

  interface Row {
    readonly userId?: string;
    readonly actorId?: string;
    readonly type?: string;
    readonly via?: string;
  }

  function insert(grace: string, row: Row = {}): SQL {
    return sql`
      insert into security_events (id, user_id, type, project_id, actor_id, via, details, occurred_at)
      values (${randomUUID()}, ${row.userId ?? grace}, ${row.type ?? 'agent_token.created'},
              ${randomUUID()}, ${row.actorId ?? grace}, ${row.via ?? 'web'}, '{}'::jsonb, ${at})`;
  }

  it('refuse an entry outside the rules, and keep the people they are about', async () => {
    await harness();
    const grace = await person('Grace');

    for (const broken of [
      { type: 'task.created' },
      { type: 'agent_token.used' },
      { via: 'email' },
    ] satisfies Row[]) {
      expect(await refused(insert(grace, broken)), JSON.stringify(broken)).toBe('23514');
    }
    expect(await refused(insert(grace, { userId: randomUUID() }))).toBe('23503');
    expect(await refused(insert(grace, { actorId: randomUUID() }))).toBe('23503');
    // Any project id, even of a project deleted since: the log still says what happened.
    expect(await refused(insert(grace, { type: 'member.role_changed', via: 'system' }))).toBe(
      undefined,
    );

    // People are anonymized, never deleted, so neither the person nor whoever acted can be.
    const ada = await person('Ada');
    expect(await refused(insert(grace, { actorId: ada }))).toBeUndefined();
    expect(await refused(sql`delete from users where id = ${ada}`)).toBe('23503');
    expect(await refused(sql`delete from users where id = ${grace}`)).toBe('23503');
  });
});
