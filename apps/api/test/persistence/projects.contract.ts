import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { Conflict, NotFound } from '../../src/domain/errors.js';
import type { Membership, Project, ProjectStatus, Role } from '../../src/domain/projects.js';
import type { MembershipRepository, ProjectRepository } from '../../src/repositories/projects.js';
import type { RoleRepository } from '../../src/repositories/roles.js';
import { UnitOfWorkRequiredError, type UnitOfWork } from '../../src/repositories/unit-of-work.js';
import type { UserRepository } from '../../src/repositories/users.js';

export interface ProjectHarness {
  readonly projects: ProjectRepository;
  readonly memberships: MembershipRepository;
  /** For the users that projects and memberships point at. */
  readonly users: UserRepository;
  /** For the open roles (#94) members are picked for. */
  readonly roles: RoleRepository;
  readonly uow: UnitOfWork;
}

/** The contract every project store passes. `create` returns an empty store for each test. */
export function projectContract(name: string, create: () => Promise<ProjectHarness>): void {
  describe(`ProjectRepository and MembershipRepository contract (${name})`, () => {
    let projects: ProjectRepository;
    let memberships: MembershipRepository;
    let users: UserRepository;
    let roles: RoleRepository;
    let uow: UnitOfWork;
    const at = new Date('2026-03-01T09:00:00.000Z');
    let sequence = 0;

    beforeEach(async () => {
      ({ projects, memberships, users, roles, uow } = await create());
    });

    /** Time-ordered ids, like production's UUIDv7 ones. */
    function nextId(): string {
      sequence += 1;
      return `00000000-0000-7000-8000-${sequence.toString(16).padStart(12, '0')}`;
    }

    async function user(): Promise<string> {
      const id = randomUUID();
      await users.provision({
        id,
        clerkUserId: `user_${id}`,
        email: null,
        emailVerified: false,
        displayName: 'Creator',
        avatarUrl: null,
        timezone: 'UTC',
        clerkUpdatedAt: null,
        createdAt: at,
      });
      return id;
    }

    async function project(createdBy: string, overrides: Partial<Project> = {}): Promise<Project> {
      const created: Project = {
        id: nextId(),
        title: 'Spring launch',
        description: null,
        pitchVideoUrl: null,
        plan: null,
        pageStatus: 'draft',
        pageToken: null,
        pageOpenedAt: null,
        pageClosedAt: null,
        timezone: 'Europe/London',
        status: 'forming',
        activatedAt: null,
        completedAt: null,
        cancelledAt: null,
        createdBy,
        createdAt: at,
        updatedAt: at,
        version: 1,
        ...overrides,
      };
      await projects.insert(created);
      await join(created.id, createdBy, 'owner');
      return created;
    }

    let codes = 0;
    async function join(
      projectId: string,
      userId: string,
      role: Role,
      overrides: Partial<Membership> = {},
    ): Promise<Membership> {
      codes += 1;
      const membership: Membership = {
        id: randomUUID(),
        projectId,
        userId,
        role,
        roleId: null,
        refCode: `REF${String(codes).padStart(5, '2')}`,
        showOnPage: false,
        joinedAt: at,
        leftAt: null,
        ...overrides,
      };
      await memberships.insert(membership);
      return membership;
    }

    it('lists every project a person was in, left ones too, earliest first (#58)', async () => {
      const grace = await user();
      const ada = await user();
      const film = await project(ada);
      const show = await project(ada);
      const left = await join(film.id, grace, 'member', {
        leftAt: new Date(at.getTime() + 60_000),
      });
      const current = await join(show.id, grace, 'member', {
        joinedAt: new Date(at.getTime() + 120_000),
      });

      expect(await memberships.historyOf(grace)).toEqual([left, current]);
      expect(await memberships.historyOf(await user())).toEqual([]);
    });

    it('stores a project and finds it by id', async () => {
      const created = await project(await user(), {
        description: 'Two channels, one film.',
        pitchVideoUrl: 'https://example.com/pitch',
        plan: 'Week one: scripts.',
      });
      expect(await projects.get(created.id)).toEqual(created);
      expect(await projects.get(randomUUID())).toBeNull();
    });

    it('finds several projects at once, skipping ids that match none', async () => {
      const ada = await user();
      const [first, second] = [await project(ada), await project(ada, { title: 'Second' })];
      const found = await projects.getMany([second.id, randomUUID(), first.id, second.id]);
      expect([...found].sort((a, b) => a.id.localeCompare(b.id))).toEqual([first, second]);
      expect(await projects.getMany([])).toEqual([]);
    });

    it('updates a project, and refuses one that does not exist', async () => {
      const created = await project(await user());
      const later = new Date('2026-03-02T09:00:00.000Z');
      const changed: Project = {
        ...created,
        title: 'Summer launch',
        plan: 'Now in summer.',
        timezone: 'America/New_York',
        status: 'active',
        activatedAt: later,
        pageStatus: 'closed',
        pageToken: 'c'.repeat(22),
        pageOpenedAt: at,
        pageClosedAt: later,
        updatedAt: later,
        version: 2,
      };

      await projects.update(changed);

      expect(await projects.get(created.id)).toEqual(changed);
      await expect(projects.update({ ...changed, id: randomUUID() })).rejects.toThrow(NotFound);
    });

    it('finds a project by its page token, in any page status (#92)', async () => {
      const ada = await user();
      const open = await project(ada, {
        description: 'Out now.',
        pageStatus: 'open',
        pageToken: 'a'.repeat(22),
        pageOpenedAt: at,
      });
      const closed = await project(ada, {
        description: 'Gone quiet.',
        pageStatus: 'closed',
        pageToken: 'b'.repeat(22),
        pageOpenedAt: at,
        pageClosedAt: new Date(at.getTime() + 60_000),
      });
      await project(ada);

      expect(await projects.getByPageToken('a'.repeat(22))).toEqual(open);
      expect(await projects.getByPageToken('b'.repeat(22))).toEqual(closed);
      expect(await projects.getByPageToken('A'.repeat(22))).toBeNull();
      expect(await projects.getByPageToken('d'.repeat(22))).toBeNull();
    });

    it('locks a project only inside a unit of work', async () => {
      const created = await project(await user());
      await expect(projects.getForUpdate(created.id)).rejects.toThrow(UnitOfWorkRequiredError);
      expect(await uow.run(() => projects.getForUpdate(created.id))).toEqual(created);
      expect(await uow.run(() => projects.getForUpdate(randomUUID()))).toBeNull();
    });

    it('stores memberships, one per user and project', async () => {
      const [owner, member] = [await user(), await user()];
      const created = await project(owner);
      const membership = await join(created.id, member, 'member');

      expect(await memberships.get(created.id, member)).toEqual(membership);
      expect(await memberships.get(created.id, await user())).toBeNull();
      expect(await memberships.count(created.id)).toBe(2);
      await expect(join(created.id, member, 'owner')).rejects.toThrow(Conflict);
      await expect(join(created.id, member, 'owner')).rejects.toMatchObject({
        code: 'membership_exists',
      });
    });

    it('deletes a project with its memberships, leaving other projects alone', async () => {
      const [owner, member] = [await user(), await user()];
      const doomed = await project(owner);
      await join(doomed.id, member, 'member');
      const kept = await project(owner);

      await projects.delete(doomed.id);

      expect(await projects.get(doomed.id)).toBeNull();
      expect(await memberships.get(doomed.id, owner)).toBeNull();
      expect(await memberships.count(doomed.id)).toBe(0);
      expect(await projects.get(kept.id)).toEqual(kept);
      expect(await memberships.count(kept.id)).toBe(1);
    });

    it("lists a user's projects newest first, with their role, a page at a time", async () => {
      const [ada, grace] = [await user(), await user()];
      const first = await project(ada);
      const graces = await project(grace);
      await join(graces.id, ada, 'member');
      const third = await project(ada, { status: 'active', activatedAt: at });
      await project(grace);

      const all = await projects.listForMember(ada, { status: null, after: null, limit: 10 });
      expect(all).toEqual([
        { project: third, role: 'owner' },
        { project: graces, role: 'member' },
        { project: first, role: 'owner' },
      ]);

      const page = await projects.listForMember(ada, { status: null, after: null, limit: 1 });
      expect(page.map(({ project }) => project.id)).toEqual([third.id, graces.id]);
      const rest = await projects.listForMember(ada, { status: null, after: graces.id, limit: 1 });
      expect(rest.map(({ project }) => project.id)).toEqual([first.id]);
    });

    it('lists only projects in the state asked for', async () => {
      const ada = await user();
      const statuses: ProjectStatus[] = ['forming', 'active', 'done'];
      const created = [];
      for (const status of statuses) {
        const activatedAt = status === 'forming' ? null : at;
        const completedAt = status === 'done' ? at : null;
        created.push(await project(ada, { status, activatedAt, completedAt }));
      }

      for (const [index, status] of statuses.entries()) {
        const rows = await projects.listForMember(ada, { status, after: null, limit: 10 });
        expect(rows.map(({ project }) => project.id)).toEqual([created[index]!.id]);
      }
      expect(
        await projects.listForMember(await user(), { status: null, after: null, limit: 10 }),
      ).toEqual([]);
    });

    describe('memberships', () => {
      const later = (minutes: number) => new Date(at.getTime() + minutes * 60_000);

      it('says whether two users are current members of one project', async () => {
        const [ada, grace, alan, linus] = [await user(), await user(), await user(), await user()];
        const shared = await project(ada);
        await join(shared.id, grace, 'member');
        const left = await join(shared.id, alan, 'member');
        await memberships.update({ ...left, leftAt: later(5) });
        // Grace and Linus share a project Ada isn't in.
        const elsewhere = await project(linus);
        await join(elsewhere.id, grace, 'member');

        expect(await memberships.shareProject(ada, grace)).toBe(true);
        expect(await memberships.shareProject(grace, ada)).toBe(true);
        expect(await memberships.shareProject(grace, linus)).toBe(true);
        expect(await memberships.shareProject(ada, alan)).toBe(false);
        expect(await memberships.shareProject(alan, ada)).toBe(false);
        expect(await memberships.shareProject(ada, linus)).toBe(false);
        expect(await memberships.shareProject(ada, randomUUID())).toBe(false);
      });

      it('finds a current membership by id, within its project only', async () => {
        const [owner, member] = [await user(), await user()];
        const created = await project(owner);
        const other = await project(owner);
        const membership = await join(created.id, member, 'member');

        expect(await memberships.getById(created.id, membership.id)).toEqual(membership);
        expect(await memberships.getById(other.id, membership.id)).toBeNull();
        expect(await memberships.getById(created.id, randomUUID())).toBeNull();
      });

      it('finds a current membership by its referral code, within its project only', async () => {
        const [owner, member] = [await user(), await user()];
        const created = await project(owner);
        const other = await project(owner);
        const membership = await join(created.id, member, 'member');

        expect(await memberships.getByRefCode(created.id, membership.refCode)).toEqual(membership);
        expect(await memberships.getByRefCode(other.id, membership.refCode)).toBeNull();
        expect(await memberships.getByRefCode(created.id, 'REF99999')).toBeNull();

        await memberships.update({ ...membership, leftAt: later(5) });
        expect(await memberships.getByRefCode(created.id, membership.refCode)).toBeNull();
      });

      it('keeps whether the page shows a member, off at first', async () => {
        const [owner, member] = [await user(), await user()];
        const created = await project(owner);
        const membership = await join(created.id, member, 'member', { joinedAt: later(1) });
        expect(await memberships.getById(created.id, membership.id)).toMatchObject({
          showOnPage: false,
        });

        await memberships.update({ ...membership, showOnPage: true });

        expect(await memberships.getById(created.id, membership.id)).toEqual({
          ...membership,
          showOnPage: true,
        });
        const listed = (await memberships.list(created.id)).map((item) => item.membership);
        expect(listed.map(({ showOnPage }) => showOnPage)).toEqual([false, true]);
      });

      it('saves a new role, and an ended membership is no longer found or counted', async () => {
        const [owner, member] = [await user(), await user()];
        const created = await project(owner);
        const membership = await join(created.id, member, 'member');

        await memberships.update({ ...membership, role: 'owner' });
        expect(await memberships.countOwners(created.id)).toBe(2);
        expect(await memberships.get(created.id, member)).toMatchObject({ role: 'owner' });

        await memberships.update({ ...membership, role: 'owner', leftAt: later(5) });
        expect(await memberships.get(created.id, member)).toBeNull();
        expect(await memberships.getById(created.id, membership.id)).toBeNull();
        expect(await memberships.count(created.id)).toBe(1);
        expect(await memberships.countOwners(created.id)).toBe(1);
        expect(
          await projects.listForMember(member, { status: null, after: null, limit: 10 }),
        ).toEqual([]);
        await expect(memberships.update({ ...membership, id: randomUUID() })).rejects.toMatchObject(
          { code: 'member_not_found' },
        );
      });

      it('keeps the open role someone was picked for, joining and once a member (#94)', async () => {
        const owner = await user();
        const created = await project(owner);
        const roleId = randomUUID();
        await roles.insert({
          id: roleId,
          projectId: created.id,
          title: 'Editor',
          description: null,
          pay: { kind: 'credit' },
          slots: 2,
          adultsOnly: false,
          inPerson: false,
          location: null,
          questions: [],
          videoRequired: false,
          status: 'open',
          position: 'i',
          createdAt: at,
          updatedAt: at,
          version: 1,
        });
        const picked = await join(created.id, await user(), 'joining', {
          roleId,
          joinedAt: later(1),
        });
        expect(await memberships.get(created.id, picked.userId)).toEqual(picked);
        expect(await memberships.count(created.id)).toBe(2);

        const promoted: Membership = { ...picked, role: 'member' };
        await memberships.update(promoted);
        const listed = (await memberships.list(created.id)).map((item) => item.membership);
        expect(listed).toEqual([
          expect.objectContaining({ role: 'owner', roleId: null }),
          promoted,
        ]);
      });

      it('keeps one row per user and project, even after the membership ends', async () => {
        const [owner, member] = [await user(), await user()];
        const created = await project(owner);
        const membership = await join(created.id, member, 'member');
        await memberships.update({ ...membership, leftAt: later(1) });

        await expect(join(created.id, member, 'member')).rejects.toMatchObject({
          code: 'membership_exists',
        });
        // Someone who comes back is found on their old row, to reuse it.
        expect(await memberships.get(created.id, member)).toBeNull();
        expect(await memberships.getIncludingEnded(created.id, member)).toEqual({
          ...membership,
          leftAt: later(1),
        });
        expect(await memberships.getIncludingEnded(created.id, owner)).toMatchObject({
          role: 'owner',
          leftAt: null,
        });
        expect(await memberships.getIncludingEnded(created.id, randomUUID())).toBeNull();
      });

      it('gives every membership its own referral code', async () => {
        const [owner, member] = [await user(), await user()];
        const created = await project(owner);
        const taken = (await memberships.get(created.id, owner))!.refCode;

        await expect(join(created.id, member, 'member', { refCode: taken })).rejects.toThrow();
        expect(await memberships.get(created.id, member)).toBeNull();
      });

      it('lists current members with their users, earliest joined first', async () => {
        const [owner, early, late, gone] = [await user(), await user(), await user(), await user()];
        const created = await project(owner);
        const lateMembership = await join(created.id, late, 'member', { joinedAt: later(10) });
        const earlyMembership = await join(created.id, early, 'member', { joinedAt: later(5) });
        const goneMembership = await join(created.id, gone, 'member', { joinedAt: later(1) });
        await memberships.update({ ...goneMembership, leftAt: later(20) });

        const listed = await memberships.list(created.id);

        expect(listed.map(({ membership }) => membership.userId)).toEqual([owner, early, late]);
        expect(listed[1]).toEqual({
          membership: earlyMembership,
          user: await users.get(early),
        });
        expect(listed[2]?.membership).toEqual(lateMembership);
      });

      it("lists a user's current memberships in project order", async () => {
        const [owner, member] = [await user(), await user()];
        const first = await project(owner);
        const second = await project(owner);
        const third = await project(owner);
        const kept = [
          await join(second.id, member, 'member'),
          await join(first.id, member, 'owner'),
        ];
        const ended = await join(third.id, member, 'member');
        await memberships.update({ ...ended, leftAt: later(1) });

        expect(await memberships.listForUser(member)).toEqual([kept[1], kept[0]]);
        expect(await memberships.listForUser(await user())).toEqual([]);
      });
    });
  });
}
