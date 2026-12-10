import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Role } from '../../src/domain/projects.js';
import type { PageVisit, PageVisitRepository } from '../../src/repositories/page-visits.js';
import type { MembershipRepository, ProjectRepository } from '../../src/repositories/projects.js';
import { type UnitOfWork, UnitOfWorkRequiredError } from '../../src/repositories/unit-of-work.js';
import type { UserRepository } from '../../src/repositories/users.js';

export interface PageVisitHarness {
  readonly visits: PageVisitRepository;
  readonly unitOfWork: UnitOfWork;
  /** For the projects whose pages are visited, and the members whose links bring visitors. */
  readonly projects: ProjectRepository;
  readonly memberships: MembershipRepository;
  readonly users: UserRepository;
}

/** Ids that sort as their numbers do. */
function id(n: number): string {
  return `00000000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
}

const HOUR = 60 * 60_000;

/** The contract every store of page visits (#92) passes, each test on an empty one. */
export function pageVisitContract(name: string, create: () => Promise<PageVisitHarness>): void {
  describe(`PageVisitRepository contract (${name})`, () => {
    let harness: PageVisitHarness;
    let film: string;
    let other: string;
    /** Memberships of the film, by id order. */
    let ada: string;
    let grace: string;
    const at = new Date('2026-12-01T18:00:00.000Z');
    const minutes = (n: number) => new Date(at.getTime() + n * 60_000);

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

    async function project(projectId: string, createdBy: string): Promise<string> {
      await harness.projects.insert({
        id: projectId,
        title: 'Night Market',
        description: 'A short film.',
        pitchVideoUrl: null,
        plan: null,
        pageStatus: 'open',
        pageToken: `${projectId.slice(-12)}${'p'.repeat(10)}`,
        pageOpenedAt: at,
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
      });
      return projectId;
    }

    async function join(
      membershipId: string,
      projectId: string,
      userId: string,
      role: Role,
    ): Promise<string> {
      await harness.memberships.insert({
        id: membershipId,
        projectId,
        userId,
        role,
        roleId: null,
        refCode: `V${membershipId.slice(-7).toUpperCase()}`,
        showOnPage: false,
        joinedAt: at,
        leftAt: null,
      });
      return membershipId;
    }

    beforeEach(async () => {
      harness = await create();
      const [owner, member] = [await person(), await person()];
      film = await project(id(0xf11), owner);
      other = await project(id(0xf12), owner);
      ada = await join(id(0xa1), film, owner, 'owner');
      grace = await join(id(0xa2), film, member, 'member');
      await join(id(0xa3), other, owner, 'owner');
    });

    function visit(overrides: Partial<PageVisit> = {}): PageVisit {
      return {
        projectId: film,
        memberId: null,
        visitorKey: 'k'.repeat(64),
        day: '2026-12-01',
        at,
        ...overrides,
      };
    }

    /** Counts it in a unit, as the service does, against the hour before it. */
    function count(counted: PageVisit): Promise<boolean> {
      const since = new Date(counted.at.getTime() - HOUR);
      return harness.unitOfWork.run(() => harness.visits.count(counted, since));
    }

    it('counts a visitor once an hour on each page', async () => {
      expect(await count(visit())).toBe(true);
      expect(await count(visit({ at: minutes(30) }))).toBe(false);
      expect(await count(visit({ at: minutes(59) }))).toBe(false);
      expect(await count(visit({ at: minutes(60) }))).toBe(true);
      // Someone else, and the same visitor on another page.
      expect(await count(visit({ visitorKey: 'j'.repeat(64), at: minutes(61) }))).toBe(true);
      expect(await count(visit({ projectId: other, at: minutes(61) }))).toBe(true);

      expect(await harness.visits.list(film, '2026-12-01')).toEqual([
        { day: '2026-12-01', memberId: null, visits: 3 },
      ]);
      expect(await harness.visits.list(other, '2026-12-01')).toEqual([
        { day: '2026-12-01', memberId: null, visits: 1 },
      ]);
    });

    it('counts each day by member, nobody first, newest day first', async () => {
      const visits: [string, string | null, number][] = [
        ['2026-11-29', grace, 1],
        ['2026-11-30', null, 2],
        ['2026-11-30', grace, 1],
        ['2026-11-30', ada, 3],
        ['2026-12-01', grace, 2],
      ];
      let visitor = 0;
      for (const [day, memberId, times] of visits) {
        for (let n = 0; n < times; n += 1) {
          visitor += 1;
          expect(await count(visit({ day, memberId, visitorKey: `v${String(visitor)}` }))).toBe(
            true,
          );
        }
      }

      expect(await harness.visits.list(film, '2026-11-30')).toEqual([
        { day: '2026-12-01', memberId: grace, visits: 2 },
        { day: '2026-11-30', memberId: null, visits: 2 },
        { day: '2026-11-30', memberId: ada, visits: 3 },
        { day: '2026-11-30', memberId: grace, visits: 1 },
      ]);
      expect(await harness.visits.list(film, '2026-12-02')).toEqual([]);
      expect(await harness.visits.list(other, '2026-11-01')).toEqual([]);
    });

    it("totals the visits each member's link brought, all days together (#52)", async () => {
      let visitor = 0;
      for (const [day, memberId] of [
        ['2026-11-29', grace],
        ['2026-11-30', grace],
        ['2026-11-30', grace],
        ['2026-11-30', null],
        ['2026-12-01', ada],
      ] as const) {
        visitor += 1;
        await count(visit({ day, memberId, visitorKey: `t${String(visitor)}` }));
      }

      expect(await harness.visits.memberTotal(film, grace)).toBe(3);
      expect(await harness.visits.memberTotal(film, ada)).toBe(1);
      expect(await harness.visits.memberTotal(other, grace)).toBe(0);
    });

    it('counts one of two visits at once from one visitor', async () => {
      const results = await Promise.all([count(visit()), count(visit({ at: minutes(1) }))]);
      expect(results.filter(Boolean)).toHaveLength(1);
      expect(await harness.visits.list(film, '2026-12-01')).toEqual([
        { day: '2026-12-01', memberId: null, visits: 1 },
      ]);
    });

    it('counts only inside a unit of work', async () => {
      await expect(harness.visits.count(visit(), minutes(-60))).rejects.toThrow(
        UnitOfWorkRequiredError,
      );
    });

    it('keeps one salt a day, the first one offered', async () => {
      expect(await harness.visits.salt('2026-12-01', 'a'.repeat(43))).toBe('a'.repeat(43));
      expect(await harness.visits.salt('2026-12-01', 'b'.repeat(43))).toBe('a'.repeat(43));
      expect(await harness.visits.salt('2026-12-02', 'b'.repeat(43))).toBe('b'.repeat(43));
    });

    it('forgets visitors counted before a time, and the salts of earlier days', async () => {
      await count(visit());
      await count(visit({ visitorKey: 'j'.repeat(64), at: minutes(50) }));

      expect(await harness.visits.purgeVisitors(minutes(10))).toBe(1);
      expect(await harness.visits.purgeVisitors(minutes(10))).toBe(0);
      // The one forgotten counts again; the one kept does not, within its hour.
      expect(await count(visit({ at: minutes(55) }))).toBe(true);
      expect(await count(visit({ visitorKey: 'j'.repeat(64), at: minutes(55) }))).toBe(false);

      await harness.visits.salt('2026-11-30', 'a'.repeat(43));
      await harness.visits.salt('2026-12-01', 'b'.repeat(43));
      expect(await harness.visits.purgeSalts('2026-12-01')).toBe(1);
      expect(await harness.visits.salt('2026-11-30', 'c'.repeat(43))).toBe('c'.repeat(43));
      expect(await harness.visits.salt('2026-12-01', 'c'.repeat(43))).toBe('b'.repeat(43));
    });

    it('go with their project', async () => {
      await count(visit({ memberId: grace }));
      await count(visit({ projectId: other }));

      await harness.projects.delete(film);

      expect(await harness.visits.list(film, '2026-01-01')).toEqual([]);
      expect(await harness.visits.list(other, '2026-01-01')).toEqual([
        { day: '2026-12-01', memberId: null, visits: 1 },
      ]);
      expect(await harness.visits.purgeVisitors(minutes(60 * 24))).toBe(1);
    });
  });
}
