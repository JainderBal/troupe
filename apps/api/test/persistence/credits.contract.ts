import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Credit } from '../../src/domain/credits.js';
import type { Project } from '../../src/domain/projects.js';
import type { CreditQuery, CreditRepository } from '../../src/repositories/credits.js';
import type { ProjectRepository } from '../../src/repositories/projects.js';
import { type UnitOfWork, UnitOfWorkRequiredError } from '../../src/repositories/unit-of-work.js';
import type { UserRepository } from '../../src/repositories/users.js';

export interface CreditHarness {
  readonly credits: CreditRepository;
  readonly unitOfWork: UnitOfWork;
  /** For the projects credits are for, and the people they are of. */
  readonly projects: ProjectRepository;
  readonly users: UserRepository;
}

/** Ids that sort as their numbers do. */
function id(n: number): string {
  return `00000000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
}

/** The contract every store of credits (#101) passes, each test on an empty one. */
export function creditContract(name: string, create: () => Promise<CreditHarness>): void {
  describe(`credit repository contract (${name})`, () => {
    let harness: CreditHarness;
    let grace: string;
    let ada: string;
    const at = new Date('2027-03-02T10:00:00.000Z');
    let sequence = 0x500;
    const nextId = () => id((sequence += 1));

    const run = <T>(work: () => Promise<T>) => harness.unitOfWork.run(work);

    async function user(name: string): Promise<string> {
      const userId = randomUUID();
      await harness.users.provision({
        id: userId,
        clerkUserId: `user_${userId}`,
        email: null,
        emailVerified: false,
        displayName: name,
        avatarUrl: null,
        timezone: 'UTC',
        clerkUpdatedAt: null,
        createdAt: at,
      });
      return userId;
    }

    async function project(): Promise<string> {
      const created: Project = {
        id: nextId(),
        title: 'Night Market',
        description: 'A short film.',
        pitchVideoUrl: null,
        plan: null,
        pageStatus: 'draft',
        pageToken: null,
        pageOpenedAt: null,
        pageClosedAt: null,
        timezone: 'UTC',
        status: 'done',
        activatedAt: at,
        completedAt: at,
        cancelledAt: null,
        createdBy: grace,
        createdAt: at,
        updatedAt: at,
        version: 1,
      };
      await run(() => harness.projects.insert(created));
      return created.id;
    }

    function credit(projectId: string, overrides: Partial<Credit> = {}): Credit {
      return {
        id: nextId(),
        userId: grace,
        projectId,
        projectTitle: 'Night Market',
        roleTitle: 'Editor',
        releasedOn: '2027-03-01',
        refCode: 'GRC23456',
        hidden: false,
        createdAt: at,
        updatedAt: at,
        ...overrides,
      };
    }

    const query = (overrides: Partial<CreditQuery> = {}): CreditQuery => ({
      withHidden: false,
      after: null,
      limit: 10,
      ...overrides,
    });
    const ids = (credits: readonly Credit[]) => credits.map((row) => row.id);

    beforeEach(async () => {
      harness = await create();
      grace = await user('Grace');
      ada = await user('Ada');
    });

    it('keeps one credit per person and project, the first as it was, only in a unit', async () => {
      const projectId = await project();
      const first = credit(projectId);

      expect(await run(() => harness.credits.insert(first))).toBe(true);
      expect(
        await run(() => harness.credits.insert(credit(projectId, { roleTitle: 'Colorist' }))),
      ).toBe(false);
      expect(await run(() => harness.credits.insert(credit(projectId, { userId: ada })))).toBe(
        true,
      );
      expect(await harness.credits.get(first.id)).toEqual(first);
      expect(await run(() => harness.credits.get(first.id, { forUpdate: true }))).toEqual(first);
      expect(await harness.credits.get(randomUUID())).toBeNull();
      await expect(harness.credits.insert(credit(await project()))).rejects.toBeInstanceOf(
        UnitOfWorkRequiredError,
      );
    });

    it("lists a person's credits, latest release first, then newest, a page at a time", async () => {
      const [spring, summer, autumn, winter] = [
        await project(),
        await project(),
        await project(),
        await project(),
      ] as [string, string, string, string];
      const march = credit(spring, { releasedOn: '2027-03-01' });
      const marchAgain = credit(summer, { releasedOn: '2027-03-01' });
      const may = credit(autumn, { releasedOn: '2027-05-20', hidden: true });
      const january = credit(winter, { releasedOn: '2026-01-31' });
      const adas = credit(spring, { userId: ada, releasedOn: '2028-01-01' });
      for (const row of [march, marchAgain, may, january, adas]) {
        await run(() => harness.credits.insert(row));
      }

      expect(ids(await harness.credits.listOf(grace, query()))).toEqual(
        ids([marchAgain, march, january]),
      );
      expect(ids(await harness.credits.listOf(grace, query({ withHidden: true })))).toEqual(
        ids([may, marchAgain, march, january]),
      );
      // Up to one more than asked for, so the caller knows of a next page.
      expect(ids(await harness.credits.listOf(grace, query({ limit: 1 })))).toEqual(
        ids([marchAgain, march]),
      );
      expect(
        ids(
          await harness.credits.listOf(
            grace,
            query({ withHidden: true, after: { releasedOn: '2027-03-01', id: marchAgain.id } }),
          ),
        ),
      ).toEqual(ids([march, january]));
      expect(
        ids(
          await harness.credits.listOf(
            grace,
            query({ after: { releasedOn: '2027-03-01', id: march.id } }),
          ),
        ),
      ).toEqual(ids([january]));
      expect(await harness.credits.listOf(randomUUID(), query())).toEqual([]);
    });

    it('saves only whether it is hidden, only in a unit', async () => {
      const made = credit(await project());
      await run(() => harness.credits.insert(made));
      const later = new Date('2027-03-05T10:00:00.000Z');

      await run(() =>
        harness.credits.update({
          ...made,
          hidden: true,
          roleTitle: 'Colorist',
          releasedOn: '2030-01-01',
          updatedAt: later,
        }),
      );
      expect(await harness.credits.get(made.id)).toEqual({
        ...made,
        hidden: true,
        updatedAt: later,
      });
      await expect(harness.credits.update(made)).rejects.toBeInstanceOf(UnitOfWorkRequiredError);
      await expect(
        run(() => harness.credits.update(credit(made.projectId, { id: randomUUID() }))),
      ).rejects.toThrow('is not stored');
    });

    it("deletes all of a person's credits, and nobody else's", async () => {
      const [spring, summer] = [await project(), await project()];
      const graces = [credit(spring), credit(summer, { hidden: true })];
      const adas = credit(spring, { userId: ada });
      for (const row of [...graces, adas]) await run(() => harness.credits.insert(row));

      expect(await run(() => harness.credits.deleteOf(grace))).toBe(2);
      expect(await harness.credits.listOf(grace, query({ withHidden: true }))).toEqual([]);
      expect(await harness.credits.get(adas.id)).toEqual(adas);
      expect(await run(() => harness.credits.deleteOf(grace))).toBe(0);
    });
  });
}
