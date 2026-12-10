import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { PostgresActivityRepository } from '../../src/infra/db/activity-repository.js';
import { sqlStateOf } from '../../src/infra/db/errors.js';
import { PostgresProjectRepository } from '../../src/infra/db/project-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../../src/infra/db/user-repository.js';
import type { ActivityPosition } from '../../src/repositories/activity.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { planOf } from '../support/plans.js';
import { activityContract } from './activity.contract.js';

const testDatabase = useTestDatabase();

async function harness() {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const uow = new PostgresUnitOfWork(db, silentLogger);
  return {
    users: new PostgresUserRepository(uow),
    projects: new PostgresProjectRepository(uow),
    activities: new PostgresActivityRepository(uow),
  };
}

activityContract('postgres', harness);

/** A person, inserted directly, and a way to add projects they created. */
async function setting() {
  const { users, projects, activities } = await harness();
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
  const project = async () => {
    const id = randomUUID();
    await projects.insert({
      id,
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
    return id;
  };
  return { activities, at, userId, project };
}

describe('activity in Postgres', () => {
  it('refuses rows that break its rules', async () => {
    const { userId, project } = await setting();
    const { db } = testDatabase.database;
    const projectId = await project();
    const row = {
      project: projectId,
      actor: userId,
      via: 'web',
      objectKind: null as string | null,
      objectId: null as string | null,
      audienceKind: 'members',
      audienceUserIds: null as string | null,
    };
    const insert = (overrides: Partial<typeof row>) => {
      const values = { ...row, ...overrides };
      return db
        .execute(
          sql`insert into activities (id, project_id, type, actor_id, via, object_kind, object_id,
                data, audience_kind, audience_user_ids, created_at)
              values (${randomUUID()}, ${values.project}, 'project.created', ${values.actor},
                ${values.via}, ${values.objectKind}, ${values.objectId}, '{}',
                ${values.audienceKind}, ${values.audienceUserIds}::uuid[], now())`,
        )
        .then(
          () => 'ok',
          (error: unknown) => sqlStateOf(error),
        );
    };

    expect(await insert({})).toBe('ok');
    // 23514: check_violation.
    expect(await insert({ via: 'email' })).toBe('23514');
    expect(await insert({ objectKind: 'proposal' })).toBe('23514');
    expect(await insert({ objectId: randomUUID() })).toBe('23514');
    expect(await insert({ audienceKind: 'public' })).toBe('23514');
    // Everyone in the project, joining members too (#94); never named people as well.
    expect(await insert({ audienceKind: 'everyone' })).toBe('ok');
    expect(await insert({ audienceKind: 'everyone', audienceUserIds: `{${userId}}` })).toBe(
      '23514',
    );
    expect(await insert({ audienceUserIds: `{${userId}}` })).toBe('23514');
    expect(await insert({ audienceKind: 'users' })).toBe('23514');
    expect(await insert({ audienceKind: 'users', audienceUserIds: '{}' })).toBe('23514');
    expect(await insert({ audienceKind: 'users', audienceUserIds: `{${userId}}` })).toBe('ok');
    // 23503: foreign_key_violation, for a project or a person that does not exist.
    expect(await insert({ project: randomUUID() })).toBe('23503');
    expect(await insert({ actor: randomUUID() })).toBe('23503');
  });

  it('pages the feed by reading its index backwards, with no sort', async () => {
    const { activities, at, userId, project } = await setting();
    const { db } = testDatabase.database;
    const projectId = await project();
    const elsewhere = await project();
    // Enough entries that Postgres would rather not read and sort them all: 2,000 a project,
    // one a second, a tenth of them for owners only.
    await db.execute(
      sql`insert into activities (id, project_id, type, actor_id, via, data, audience_kind,
            created_at)
          select gen_random_uuid(), p.id, 'task.created', ${userId}, 'web', '{}',
            case when g % 10 = 0 then 'owners' else 'members' end,
            ${at.toISOString()}::timestamptz + make_interval(secs => g)
          from (values (${projectId}::uuid), (${elsewhere}::uuid)) as p (id),
            generate_series(1, 2000) as g`,
    );
    await db.execute(sql`analyze activities`);
    const viewer = { userId, membership: 'member' } as const;
    const page = (before: ActivityPosition | null) => () =>
      activities.list(projectId, { viewer, type: null, actorId: null, before, limit: 50 });

    // The first page, and one further on.
    for (const before of [null, { createdAt: new Date(at.getTime() + 1_000_000), id: userId }]) {
      const plan = await planOf(testDatabase.database, page(before));
      expect(plan.map((node) => node['Node Type'])).toEqual(['Limit', 'Index Scan']);
      expect(plan[1]).toMatchObject({
        'Index Name': 'activities_feed_idx',
        'Scan Direction': 'Backward',
      });
    }
  });

  it('refuses an outbox event made in an unknown way', async () => {
    const { db } = testDatabase.database;
    const append = (via: string) =>
      db
        .execute(
          sql`insert into outbox_events (id, type, project_id, actor_id, via, audience, payload,
                occurred_at)
              values (${randomUUID()}, 'project.created', ${randomUUID()}, 'user-1', ${via},
                '{"kind":"members"}', '{}', now())`,
        )
        .then(
          () => 'ok',
          (error: unknown) => sqlStateOf(error),
        );

    expect(await append('system')).toBe('ok');
    expect(await append('email')).toBe('23514');
  });
});
