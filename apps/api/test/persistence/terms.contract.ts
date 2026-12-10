import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { Conflict, NotFound } from '../../src/domain/errors.js';
import type { Project } from '../../src/domain/projects.js';
import type { TermsProposal } from '../../src/domain/terms.js';
import type { ProjectRepository } from '../../src/repositories/projects.js';
import type { TermsRepository } from '../../src/repositories/terms.js';
import { UnitOfWorkRequiredError, type UnitOfWork } from '../../src/repositories/unit-of-work.js';
import type { UserRepository } from '../../src/repositories/users.js';

export interface TermsHarness {
  readonly terms: TermsRepository;
  readonly projects: ProjectRepository;
  /** For the users that proposals point at. */
  readonly users: UserRepository;
  readonly uow: UnitOfWork;
}

/** The contract every terms store passes. `create` returns an empty store for each test. */
export function termsContract(name: string, create: () => Promise<TermsHarness>): void {
  describe(`TermsRepository contract (${name})`, () => {
    let terms: TermsRepository;
    let projects: ProjectRepository;
    let users: UserRepository;
    let uow: UnitOfWork;
    const at = new Date('2026-03-01T09:00:00.000Z');
    const later = new Date('2026-03-02T09:00:00.000Z');
    let sequence = 0;

    beforeEach(async () => {
      ({ terms, projects, users, uow } = await create());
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

    async function project(createdBy: string): Promise<Project> {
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
      };
      await projects.insert(created);
      return created;
    }

    /** Two creators and their project. */
    async function setup(): Promise<{ projectId: string; ada: string; grace: string }> {
      const [ada, grace] = [await user(), await user()];
      return { projectId: (await project(ada)).id, ada, grace };
    }

    function proposal(
      projectId: string,
      [ada, grace]: readonly [string, string],
      overrides: Partial<TermsProposal> = {},
    ): TermsProposal {
      return {
        id: nextId(),
        projectId,
        version: 1,
        parentVersion: null,
        proposedBy: ada,
        status: 'open',
        startDate: '2026-04-01',
        endDate: '2026-04-30',
        notes: 'Two videos, one launch.',
        deliverables: [
          {
            key: 'k-film',
            userId: grace,
            description: 'Edit the launch film',
            quantity: 1,
            dueDate: '2026-04-20',
          },
          { key: 'k-posts', userId: ada, description: 'Posts', quantity: 3, dueDate: null },
        ],
        split: [
          { userId: grace, kind: 'fixed', cents: 50_000 },
          { userId: ada, kind: 'share', bps: 10_000 },
        ],
        releaseDate: '2026-05-01',
        currency: 'eur',
        sources: [
          { key: 'k-backing', label: 'Backing', kind: 'through_troupe', receiverId: null },
          { key: 'k-upload', label: 'The shared upload', kind: 'settled_up', receiverId: ada },
          { key: 'k-own', label: 'Our own channels', kind: 'kept', receiverId: null },
        ],
        costsRepaidFirst: false,
        conceptOwnerId: grace,
        leaverRule: 'forfeit',
        acceptances: [{ userId: ada, acceptedAt: at }],
        createdAt: at,
        closedAt: null,
        ...overrides,
      };
    }

    const insert = (row: TermsProposal) => uow.run(() => terms.insert(row));

    async function conflictCode(promise: Promise<unknown>): Promise<string> {
      const error = await promise.then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(Conflict);
      return (error as Conflict).code;
    }

    it('stores a proposal with its parts, in order, and finds it by version and as the open one', async () => {
      const { projectId, ada, grace } = await setup();
      const stored = proposal(projectId, [ada, grace]);

      await insert(stored);

      expect(await terms.get(projectId, 1)).toEqual(stored);
      expect(await terms.getOpen(projectId)).toEqual(stored);
      expect(await terms.get(projectId, 2)).toBeNull();
      expect(await terms.get(randomUUID(), 1)).toBeNull();
      expect(await terms.getOpen(randomUUID())).toBeNull();
    });

    it('stores terms without dates, notes or deliverables', async () => {
      const { projectId, ada, grace } = await setup();
      const bare = proposal(projectId, [ada, grace], {
        startDate: null,
        endDate: null,
        notes: null,
        deliverables: [],
        acceptances: [],
      });

      await insert(bare);

      expect(await terms.get(projectId, 1)).toEqual(bare);
    });

    it('stores only inside a unit of work, all of a proposal or none of it', async () => {
      const { projectId, ada, grace } = await setup();
      await expect(terms.insert(proposal(projectId, [ada, grace]))).rejects.toThrow(
        UnitOfWorkRequiredError,
      );
      await expect(
        uow.run(async () => {
          await terms.insert(proposal(projectId, [ada, grace]));
          throw new Error('the change failed');
        }),
      ).rejects.toThrow('the change failed');
      expect(await terms.latestVersion(projectId)).toBe(0);
    });

    it('keeps one open proposal per project, and each version once', async () => {
      const { projectId, ada, grace } = await setup();
      const other = await project(ada);
      await insert(proposal(projectId, [ada, grace]));

      expect(await conflictCode(insert(proposal(projectId, [ada, grace], { version: 2 })))).toBe(
        'proposal_open',
      );
      expect(
        await conflictCode(
          insert(proposal(projectId, [ada, grace], { version: 1, status: 'withdrawn' })),
        ),
      ).toBe('proposal_version_taken');
      // Closed versions, and other projects, do not count.
      await insert(proposal(projectId, [ada, grace], { version: 2, status: 'declined' }));
      await insert(proposal(other.id, [ada, grace]));
      expect(await terms.latestVersion(projectId)).toBe(2);
      expect(await terms.latestVersion(other.id)).toBe(1);
      expect(await terms.latestVersion(randomUUID())).toBe(0);
    });

    it('closes a proposal, after which the project has none open', async () => {
      const { projectId, ada, grace } = await setup();
      const open = proposal(projectId, [ada, grace]);
      await insert(open);

      await terms.close(open.id, 'superseded', later);

      expect(await terms.getOpen(projectId)).toBeNull();
      expect(await terms.get(projectId, 1)).toEqual({
        ...open,
        status: 'superseded',
        closedAt: later,
      });
      await expect(terms.close(randomUUID(), 'declined', later)).rejects.toThrow(NotFound);
      // A new version can be open now.
      await insert(proposal(projectId, [ada, grace], { version: 2, parentVersion: 1 }));
      expect((await terms.getOpen(projectId))?.version).toBe(2);
    });

    it('records each acceptance once, earliest first', async () => {
      const { projectId, ada, grace } = await setup();
      const linus = await user();
      const open = proposal(projectId, [ada, grace]);
      await insert(open);

      expect(await terms.addAcceptance(open.id, grace, later)).toBe(true);
      expect(await terms.addAcceptance(open.id, grace, later)).toBe(false);
      expect(await terms.addAcceptance(open.id, linus, at)).toBe(true);

      const ties = [ada, linus].sort();
      expect((await terms.get(projectId, 1))?.acceptances).toEqual([
        { userId: ties[0], acceptedAt: at },
        { userId: ties[1], acceptedAt: at },
        { userId: grace, acceptedAt: later },
      ]);
      await expect(terms.addAcceptance(randomUUID(), ada, at)).rejects.toThrow(NotFound);
    });

    it("lists a project's proposals newest first, a page at a time", async () => {
      const { projectId, ada, grace } = await setup();
      const versions: TermsProposal[] = [];
      for (const version of [1, 2, 3]) {
        const row = proposal(projectId, [ada, grace], {
          version,
          parentVersion: version === 1 ? null : version - 1,
          status: version === 3 ? 'open' : 'superseded',
        });
        await insert(row);
        versions.push(row);
      }
      await insert(proposal((await project(ada)).id, [ada, grace]));

      expect(await terms.list(projectId, { before: null, limit: 1 })).toEqual([
        versions[2],
        versions[1],
      ]);
      expect(await terms.list(projectId, { before: 2, limit: 5 })).toEqual([versions[0]]);
      expect(await terms.list(randomUUID(), { before: null, limit: 5 })).toEqual([]);
    });

    it('goes with its project when the project is deleted', async () => {
      const { projectId, ada, grace } = await setup();
      await insert(proposal(projectId, [ada, grace]));

      await projects.delete(projectId);

      expect(await terms.get(projectId, 1)).toBeNull();
      expect(await terms.latestVersion(projectId)).toBe(0);
    });
  });
}
