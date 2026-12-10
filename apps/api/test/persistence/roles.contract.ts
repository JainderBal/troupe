import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Project } from '../../src/domain/projects.js';
import type { Role } from '../../src/domain/roles.js';
import type { ProjectRepository } from '../../src/repositories/projects.js';
import type { RoleRepository } from '../../src/repositories/roles.js';
import type { UserRepository } from '../../src/repositories/users.js';

export interface RoleHarness {
  readonly roles: RoleRepository;
  /** For the projects they belong to, and the people who own those. */
  readonly projects: ProjectRepository;
  readonly users: UserRepository;
}

/** Ids that sort as their numbers do. */
function id(n: number): string {
  return `00000000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
}

/** The contract every store of roles (#91) passes, each test on an empty one. */
export function roleContract(name: string, create: () => Promise<RoleHarness>): void {
  describe(`RoleRepository contract (${name})`, () => {
    let harness: RoleHarness;
    let spring: string;
    let summer: string;
    const at = new Date('2026-03-01T09:00:00.000Z');

    async function person(): Promise<string> {
      const userId = randomUUID();
      await harness.users.provision({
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
    }

    async function project(createdBy: string): Promise<string> {
      const created: Project = {
        id: randomUUID(),
        title: 'Spring launch',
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
        createdBy,
        createdAt: at,
        updatedAt: at,
        version: 1,
      };
      await harness.projects.insert(created);
      return created.id;
    }

    function role(projectId: string, overrides: Partial<Role> = {}): Role {
      return {
        id: randomUUID(),
        projectId,
        title: 'Runner',
        description: null,
        pay: { kind: 'credit' },
        slots: 1,
        adultsOnly: false,
        inPerson: false,
        location: null,
        questions: [],
        videoRequired: true,
        status: 'open',
        position: 'i',
        createdAt: at,
        updatedAt: at,
        version: 1,
        ...overrides,
      };
    }

    beforeEach(async () => {
      harness = await create();
      const ada = await person();
      spring = await project(ada);
      summer = await project(ada);
    });

    it('keeps a role of each kind of pay as it was written', async () => {
      const written = [
        role(spring, {
          title: 'Editor',
          description: 'Cuts the film.\nAll ninety seconds.',
          pay: { kind: 'share', bps: 1_250 },
          slots: 2,
          adultsOnly: true,
          questions: ['What have you cut?', 'When can you start?'],
          position: 'g',
        }),
        role(spring, {
          title: 'Grip',
          pay: { kind: 'fixed', cents: 1_000_000_000_000, currency: 'gbp' },
          adultsOnly: true,
          inPerson: true,
          location: 'Leeds',
          videoRequired: false,
          position: 'h',
        }),
        role(spring, { status: 'closed' }),
      ];
      for (const each of written) await harness.roles.insert(each);

      for (const each of written) expect(await harness.roles.get(spring, each.id)).toEqual(each);
      expect(await harness.roles.list(spring)).toEqual(written);
    });

    it('finds a role only in its own project', async () => {
      const runner = role(spring);
      await harness.roles.insert(runner);

      expect(await harness.roles.get(summer, runner.id)).toBeNull();
      expect(await harness.roles.get(spring, randomUUID())).toBeNull();
    });

    it("lists a project's roles by position, then id, open and closed", async () => {
      for (const each of [
        role(spring, { id: id(4), position: 'i5' }),
        role(spring, { id: id(3), position: 'i' }),
        role(spring, { id: id(1), position: '9', status: 'closed' }),
        role(spring, { id: id(2), position: 'i' }),
        role(summer, { id: id(5), position: '1' }),
      ]) {
        await harness.roles.insert(each);
      }

      expect((await harness.roles.list(spring)).map((each) => each.id)).toEqual([
        id(1),
        id(2),
        id(3),
        id(4),
      ]);
      expect((await harness.roles.list(summer)).map((each) => each.id)).toEqual([id(5)]);
      expect(await harness.roles.list(randomUUID())).toEqual([]);
    });

    it('saves a role as it is now, its pay of another kind included', async () => {
      const runner = role(spring);
      await harness.roles.insert(runner);
      const paid: Role = {
        ...runner,
        title: 'Lead runner',
        pay: { kind: 'fixed', cents: 50_000, currency: 'usd' },
        adultsOnly: true,
        questions: ['Why us?'],
        status: 'closed',
        position: 'k',
        updatedAt: new Date(at.getTime() + 60_000),
        version: 2,
      };
      await harness.roles.update(paid);
      expect(await harness.roles.get(spring, runner.id)).toEqual(paid);

      const shared: Role = { ...paid, pay: { kind: 'share', bps: 300 }, version: 3 };
      await harness.roles.update(shared);
      expect(await harness.roles.get(spring, runner.id)).toEqual(shared);

      const credited: Role = { ...shared, pay: { kind: 'credit' }, version: 4 };
      await harness.roles.update(credited);
      expect(await harness.roles.get(spring, runner.id)).toEqual(credited);
    });

    it('refuses to save a role it does not hold in that project', async () => {
      const runner = role(spring);
      await harness.roles.insert(runner);

      await expect(harness.roles.update({ ...runner, projectId: summer })).rejects.toMatchObject({
        code: 'role_not_found',
      });
      await expect(harness.roles.update(role(spring))).rejects.toMatchObject({
        code: 'role_not_found',
      });
      expect(await harness.roles.get(spring, runner.id)).toEqual(runner);
    });

    it('lets its roles go with their project', async () => {
      const runner = role(spring);
      const other = role(summer);
      await harness.roles.insert(runner);
      await harness.roles.insert(other);

      await harness.projects.delete(spring);

      expect(await harness.roles.get(spring, runner.id)).toBeNull();
      expect(await harness.roles.list(spring)).toEqual([]);
      expect(await harness.roles.list(summer)).toEqual([other]);
    });
  });
}
