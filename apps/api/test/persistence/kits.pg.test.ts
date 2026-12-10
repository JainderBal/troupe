import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { PostgresAgreementRepository } from '../../src/infra/db/agreement-repository.js';
import { sqlStateOf } from '../../src/infra/db/errors.js';
import { PostgresKitRepository } from '../../src/infra/db/kit-repository.js';
import {
  PostgresMembershipRepository,
  PostgresProjectRepository,
} from '../../src/infra/db/project-repository.js';
import { PostgresTermsRepository } from '../../src/infra/db/terms-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../../src/infra/db/user-repository.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { cascadesWithoutIndex } from '../support/schema.js';
import { kitContract } from './kits.contract.js';

const testDatabase = useTestDatabase();

async function harness() {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const unitOfWork = new PostgresUnitOfWork(db, silentLogger);
  return {
    kits: new PostgresKitRepository(unitOfWork),
    unitOfWork,
    projects: new PostgresProjectRepository(unitOfWork),
    memberships: new PostgresMembershipRepository(unitOfWork),
    users: new PostgresUserRepository(unitOfWork),
    terms: new PostgresTermsRepository(unitOfWork),
    agreements: new PostgresAgreementRepository(unitOfWork),
  };
}

kitContract('postgres', harness);

describe('kits in Postgres', () => {
  it('refuse a template before version 2 or with a blank text, and a kit with a post half there, not https, or written by Troupe', async () => {
    const { users, projects, memberships } = await harness();
    const { db } = testDatabase.database;
    const at = new Date('2026-12-01T18:00:00.000Z');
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
      title: 'Kits',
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
    const membershipId = randomUUID();
    await memberships.insert({
      id: membershipId,
      projectId,
      userId,
      role: 'owner',
      roleId: null,
      refCode: 'KITS0001',
      showOnPage: false,
      joinedAt: at,
      leftAt: null,
    });

    const refused = async (statement: ReturnType<typeof sql>): Promise<string | undefined> => {
      try {
        await db.execute(statement);
        return undefined;
      } catch (error) {
        return sqlStateOf(error);
      }
    };
    const template = (version: number, keyword: string | null, dmText: string) => sql`
      insert into kit_templates
        (project_id, auto_dm_keyword, dm_text, pitch_caption, release_caption, updated_by,
         updated_at, version)
      values (${projectId}, ${keyword}, ${dmText}, 'P', 'R', ${userId}, ${at}, ${version})`;
    expect(await refused(template(1, null, 'D'))).toBe('23514');
    expect(await refused(template(2, null, ''))).toBe('23514');
    expect(await refused(template(2, '', 'D'))).toBe('23514');
    const kit = (url: string | null, postedAt: Date | null, via: string, dmText: string | null) =>
      sql`
        insert into member_kits
          (membership_id, project_id, dm_text, release_post_url, release_posted_at, via,
           updated_at)
        values (${membershipId}, ${projectId}, ${dmText}, ${url}, ${postedAt}, ${via}, ${at})`;
    expect(await refused(kit('https://example.com/p', null, 'web', null))).toBe('23514');
    expect(await refused(kit(null, at, 'web', null))).toBe('23514');
    expect(await refused(kit('http://example.com/p', at, 'web', null))).toBe('23514');
    expect(await refused(kit(null, null, 'system', null))).toBe('23514');
    expect(await refused(kit(null, null, 'web', ''))).toBe('23514');
    expect(await refused(kit('https://example.com/p', at, 'claude_code', 'D'))).toBeUndefined();
    expect(
      await refused(sql`
        insert into release_reminders (membership_id, release_date, project_id, reminded_at)
        values (${randomUUID()}, '2026-12-12', ${projectId}, ${at})`),
    ).toBe('23503');
  });

  it('can delete a project or a member without scanning for their kits', async () => {
    expect(
      await cascadesWithoutIndex(testDatabase.database, [
        'kit_templates',
        'member_kits',
        'release_reminders',
      ]),
    ).toEqual([]);
  });
});
