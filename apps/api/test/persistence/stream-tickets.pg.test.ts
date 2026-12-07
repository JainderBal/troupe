import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { sqlStateOf } from '../../src/infra/db/errors.js';
import { PostgresStreamTicketRepository } from '../../src/infra/db/stream-ticket-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../../src/infra/db/user-repository.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { streamTicketContract } from './stream-tickets.contract.js';

const testDatabase = useTestDatabase();

async function harness() {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const uow = new PostgresUnitOfWork(db, silentLogger);
  return {
    tickets: new PostgresStreamTicketRepository(uow),
    users: new PostgresUserRepository(uow),
  };
}

streamTicketContract('postgres', harness);

describe('stream tickets in Postgres', () => {
  it('refuses tickets that break their rules', async () => {
    const { db } = testDatabase.database;
    await harness();
    const insert = (userId: string, lifetime: string) =>
      db
        .execute(
          sql`insert into stream_tickets (hash, user_id, created_at, expires_at)
            values (${randomUUID()}, ${userId}, now(), now() + ${lifetime}::interval)`,
        )
        .then(
          () => 'ok',
          (error: unknown) => sqlStateOf(error),
        );

    // 23503: foreign_key_violation, for a person who does not exist.
    expect(await insert(randomUUID(), '30 seconds')).toBe('23503');
    const [user] = (
      await db.execute<{ id: string }>(
        sql`insert into users (id, clerk_user_id, display_name, timezone, email_verified,
              created_at, updated_at, version)
            values (${randomUUID()}, ${`user_${randomUUID()}`}, 'Creator', 'UTC', false, now(),
              now(), 1)
            returning id`,
      )
    ).rows;
    // 23514: check_violation, for a ticket that expires before it is made.
    expect(await insert(user!.id, '-1 second')).toBe('23514');
    expect(await insert(user!.id, '30 seconds')).toBe('ok');
  });
});
