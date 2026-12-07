import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { sqlStateOf } from '../../src/infra/db/errors.js';
import { PostgresNotificationRepository } from '../../src/infra/db/notification-repository.js';
import { PostgresProjectRepository } from '../../src/infra/db/project-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../../src/infra/db/user-repository.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { cascadesWithoutIndex } from '../support/schema.js';
import { notificationContract } from './notifications.contract.js';

const testDatabase = useTestDatabase();

async function harness() {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const uow = new PostgresUnitOfWork(db, silentLogger);
  return {
    users: new PostgresUserRepository(uow),
    projects: new PostgresProjectRepository(uow),
    notifications: new PostgresNotificationRepository(uow),
  };
}

notificationContract('postgres', harness);

describe('notifications in Postgres', () => {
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
      event: randomUUID(),
      type: 'mentioned',
      project: null as string | null,
      actor: userId,
      via: 'web',
      data: '{}',
    };
    const insert = (overrides: Partial<typeof row>) => {
      const values = { ...row, event: randomUUID(), ...overrides };
      return db
        .execute(
          sql`insert into notifications (id, user_id, event_id, type, project_id, actor_id, via,
                data, created_at)
              values (${randomUUID()}, ${values.user}, ${values.event}, ${values.type},
                ${values.project}, ${values.actor}, ${values.via}, ${values.data}::jsonb, now())`,
        )
        .then(
          () => 'ok',
          (error: unknown) => sqlStateOf(error),
        );
    };
    const prefer = (type: string) =>
      db
        .execute(
          sql`insert into notification_prefs (user_id, type, in_app, email, updated_at)
              values (${userId}, ${type}, true, false, now())`,
        )
        .then(
          () => 'ok',
          (error: unknown) => sqlStateOf(error),
        );

    expect(await insert({})).toBe('ok');
    // 23514: check_violation.
    expect(await insert({ type: 'digest' })).toBe('23514');
    expect(await insert({ via: 'email' })).toBe('23514');
    expect(await insert({ data: '[]' })).toBe('23514');
    // 23505: unique_violation, for a second notification from the same event.
    const event = randomUUID();
    expect(await insert({ event })).toBe('ok');
    expect(await insert({ event })).toBe('23505');
    // 23503: foreign_key_violation, for a person or a project that does not exist.
    expect(await insert({ user: randomUUID() })).toBe('23503');
    expect(await insert({ actor: randomUUID() })).toBe('23503');
    expect(await insert({ project: randomUUID() })).toBe('23503');

    expect(await prefer('mentioned')).toBe('ok');
    expect(await prefer('mentioned')).toBe('23505');
    expect(await prefer('digest')).toBe('23514');
  });

  it('goes with its person or project through indexes', async () => {
    expect(
      await cascadesWithoutIndex(testDatabase.database, ['notifications', 'notification_prefs']),
    ).toEqual([]);
  });
});
