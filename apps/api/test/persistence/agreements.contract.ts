import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Agreement } from '../../src/domain/agreements.js';
import { Conflict } from '../../src/domain/errors.js';
import type { Project } from '../../src/domain/projects.js';
import type { TermsProposal } from '../../src/domain/terms.js';
import type { AgreementRepository } from '../../src/repositories/agreements.js';
import type { ProjectRepository } from '../../src/repositories/projects.js';
import type { TermsRepository } from '../../src/repositories/terms.js';
import { UnitOfWorkRequiredError, type UnitOfWork } from '../../src/repositories/unit-of-work.js';
import type { UserRepository } from '../../src/repositories/users.js';
import { defaultMoneyTerms } from '../../src/testing/terms.js';

export interface AgreementsHarness {
  readonly agreements: AgreementRepository;
  /** For the proposals that agreements are made from. */
  readonly terms: TermsRepository;
  readonly projects: ProjectRepository;
  readonly users: UserRepository;
  readonly uow: UnitOfWork;
}

/** The contract every agreement store passes. `create` returns an empty store for each test. */
export function agreementsContract(name: string, create: () => Promise<AgreementsHarness>): void {
  describe(`AgreementRepository contract (${name})`, () => {
    let agreements: AgreementRepository;
    let terms: TermsRepository;
    let projects: ProjectRepository;
    let users: UserRepository;
    let uow: UnitOfWork;
    const at = new Date('2026-03-01T09:00:00.000Z');
    const hours = (count: number) => new Date(at.getTime() + count * 3_600_000);
    let sequence = 0;

    beforeEach(async () => {
      ({ agreements, terms, projects, users, uow } = await create());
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

    async function project(createdBy: string): Promise<string> {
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
      return created.id;
    }

    /** Two creators, their project, and an accepted proposal per version asked for. */
    async function setup(versions = 1) {
      const [ada, grace] = [await user(), await user()];
      const projectId = await project(ada);
      const proposals: TermsProposal[] = [];
      for (let version = 1; version <= versions; version += 1) {
        const proposal: TermsProposal = {
          id: nextId(),
          projectId,
          version,
          parentVersion: version === 1 ? null : version - 1,
          proposedBy: ada,
          status: 'accepted',
          startDate: '2026-04-01',
          endDate: '2026-04-30',
          notes: 'Two videos, one launch.',
          deliverables: [],
          split: [],
          ...defaultMoneyTerms(ada),
          acceptances: [],
          createdAt: at,
          closedAt: at,
        };
        await uow.run(() => terms.insert(proposal));
        proposals.push(proposal);
      }
      return { projectId, ada, grace, proposals };
    }

    function agreement(
      proposal: TermsProposal,
      [ada, grace]: readonly [string, string],
      overrides: Partial<Agreement> = {},
    ): Agreement {
      return {
        id: nextId(),
        projectId: proposal.projectId,
        version: proposal.version,
        proposalId: proposal.id,
        proposalVersion: proposal.version,
        effectiveFrom: at,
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
          { userId: grace, kind: 'credit' },
          { userId: ada, kind: 'share', bps: 10_000 },
        ],
        releaseDate: '2026-05-01',
        currency: 'gbp',
        sources: [
          { key: 'k-sales', label: 'Sales', kind: 'through_troupe', receiverId: null },
          { key: 'k-deal', label: 'The brand deal', kind: 'settled_up', receiverId: grace },
        ],
        costsRepaidFirst: false,
        conceptOwnerId: grace,
        leaverRule: 'forfeit',
        acceptedBy: [
          { userId: ada, acceptedAt: at },
          { userId: grace, acceptedAt: hours(1) },
        ],
        ...overrides,
      };
    }

    const insert = (row: Agreement) => uow.run(() => agreements.insert(row));

    async function conflictCode(promise: Promise<unknown>): Promise<string> {
      const error = await promise.then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(Conflict);
      return (error as Conflict).code;
    }

    it('stores an agreement with its parts, in order, and finds it by version and as current', async () => {
      const { projectId, ada, grace, proposals } = await setup();
      const stored = agreement(proposals[0]!, [ada, grace]);

      await insert(stored);

      expect(await agreements.get(projectId, 1)).toEqual(stored);
      expect(await agreements.current(projectId)).toEqual(stored);
      expect(await agreements.get(projectId, 2)).toBeNull();
      expect(await agreements.current(randomUUID())).toBeNull();
    });

    it('stores an agreement without dates, notes or deliverables', async () => {
      const { projectId, ada, grace, proposals } = await setup();
      const bare = agreement(proposals[0]!, [ada, grace], {
        startDate: null,
        endDate: null,
        notes: null,
        deliverables: [],
      });

      await insert(bare);

      expect(await agreements.get(projectId, 1)).toEqual(bare);
    });

    it('stores only inside a unit of work, all of an agreement or none of it', async () => {
      const { projectId, ada, grace, proposals } = await setup();
      const row = agreement(proposals[0]!, [ada, grace]);
      await expect(agreements.insert(row)).rejects.toThrow(UnitOfWorkRequiredError);
      await expect(
        uow.run(async () => {
          await agreements.insert(row);
          throw new Error('the change failed');
        }),
      ).rejects.toThrow('the change failed');
      expect(await agreements.current(projectId)).toBeNull();
    });

    it('keeps each version once, and one agreement per proposal', async () => {
      const { ada, grace, proposals } = await setup(2);
      const [first, second] = proposals as [TermsProposal, TermsProposal];
      await insert(agreement(first, [ada, grace]));

      expect(await conflictCode(insert(agreement(second, [ada, grace], { version: 1 })))).toBe(
        'agreement_version_taken',
      );
      expect(await conflictCode(insert(agreement(first, [ada, grace], { version: 2 })))).toBe(
        'agreement_exists',
      );
    });

    it('finds the version in force at any time: the latest one that had taken effect', async () => {
      const { projectId, ada, grace, proposals } = await setup(3);
      const [first, second, third] = proposals as [TermsProposal, TermsProposal, TermsProposal];
      const v1 = agreement(first, [ada, grace], { effectiveFrom: hours(0) });
      const v2 = agreement(second, [ada, grace], { effectiveFrom: hours(24) });
      // Taking effect at the same moment as v2: the later version wins from then on.
      const v3 = agreement(third, [ada, grace], { effectiveFrom: hours(24) });
      for (const row of [v1, v2, v3]) await insert(row);

      expect(await agreements.at(projectId, hours(-1))).toBeNull();
      expect(await agreements.at(projectId, hours(0))).toEqual(v1);
      expect(await agreements.at(projectId, hours(23))).toEqual(v1);
      expect(await agreements.at(projectId, hours(24))).toEqual(v3);
      expect(await agreements.at(projectId, hours(1_000))).toEqual(v3);
      expect(await agreements.at(randomUUID(), hours(1_000))).toBeNull();
      expect(await agreements.current(projectId)).toEqual(v3);
    });

    it("lists a project's agreements newest first, a page at a time", async () => {
      const { projectId, ada, grace, proposals } = await setup(3);
      const stored = proposals.map((proposal) => agreement(proposal, [ada, grace]));
      for (const row of stored) await insert(row);
      const other = await setup();
      await insert(agreement(other.proposals[0]!, [other.ada, other.grace]));

      expect(await agreements.list(projectId, { before: null, limit: 1 })).toEqual([
        stored[2],
        stored[1],
      ]);
      expect(await agreements.list(projectId, { before: 2, limit: 5 })).toEqual([stored[0]]);
      expect(await agreements.list(randomUUID(), { before: null, limit: 5 })).toEqual([]);
    });

    it('goes with its project when the project is deleted', async () => {
      const { projectId, ada, grace, proposals } = await setup();
      await insert(agreement(proposals[0]!, [ada, grace]));

      await projects.delete(projectId);

      expect(await agreements.current(projectId)).toBeNull();
    });
  });
}
