import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { CancelRequest } from '../../src/domain/cancel-requests.js';
import { Conflict } from '../../src/domain/errors.js';
import type {
  CancelRequestRepository,
  ShipByWarningRepository,
} from '../../src/repositories/cancel-requests.js';
import type { ProjectRepository } from '../../src/repositories/projects.js';
import { type UnitOfWork, UnitOfWorkRequiredError } from '../../src/repositories/unit-of-work.js';
import type { UserRepository } from '../../src/repositories/users.js';

export interface CancelRequestHarness {
  readonly cancelRequests: CancelRequestRepository;
  readonly warnings: ShipByWarningRepository;
  readonly unitOfWork: UnitOfWork;
  /** For the projects requests are about, and the people who decide. */
  readonly projects: ProjectRepository;
  readonly users: UserRepository;
}

/** Ids that sort as their numbers do. */
function id(n: number): string {
  return `00000000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
}

/** The contract every store of cancel requests (#99) passes, each test on an empty one. */
export function cancelRequestContract(
  name: string,
  create: () => Promise<CancelRequestHarness>,
): void {
  describe(`cancel request repository contract (${name})`, () => {
    let harness: CancelRequestHarness;
    let ada: string;
    let grace: string;
    let linus: string;
    const at = new Date('2027-02-01T10:00:00.000Z');
    const minutes = (n: number) => new Date(at.getTime() + n * 60_000);
    let sequence = 0x200;
    const nextId = () => id((sequence += 1));

    const run = <T>(work: () => Promise<T>) => harness.unitOfWork.run(work);

    async function person(name: string): Promise<string> {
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
      const projectId = nextId();
      await run(() =>
        harness.projects.insert({
          id: projectId,
          title: 'Night Market',
          description: 'A short film.',
          pitchVideoUrl: null,
          plan: null,
          pageStatus: 'draft',
          pageToken: null,
          pageOpenedAt: null,
          pageClosedAt: null,
          timezone: 'UTC',
          status: 'active',
          activatedAt: at,
          completedAt: null,
          cancelledAt: null,
          createdBy: ada,
          createdAt: at,
          updatedAt: at,
          version: 1,
        }),
      );
      return projectId;
    }

    /** Ada's open request, approved by her as she asked. */
    function asked(projectId: string, createdAt = at): CancelRequest {
      return {
        id: nextId(),
        projectId,
        requestedBy: ada,
        reason: 'Our lead left the film.',
        status: 'open',
        approvals: [{ userId: ada, at: createdAt }],
        decidedBy: null,
        decidedAt: null,
        lapseReason: null,
        createdAt,
        updatedAt: createdAt,
        version: 1,
      };
    }

    function approvedBy(request: CancelRequest, userId: string, when: Date): CancelRequest {
      return {
        ...request,
        approvals: [...request.approvals, { userId, at: when }],
        updatedAt: when,
        version: request.version + 1,
      };
    }

    function ended(
      request: CancelRequest,
      changes: Pick<CancelRequest, 'status' | 'decidedBy'> & Partial<CancelRequest>,
    ): CancelRequest {
      return {
        ...request,
        decidedAt: minutes(30),
        updatedAt: minutes(30),
        version: request.version + 1,
        ...changes,
      };
    }

    beforeEach(async () => {
      harness = await create();
      [ada, grace, linus] = [await person('Ada'), await person('Grace'), await person('Linus')];
    });

    it('keeps a request with its approvals, and reads it back by id, open, and as the newest', async () => {
      const projectId = await project();
      const request = asked(projectId);
      await run(() => harness.cancelRequests.insert(request));

      expect(await harness.cancelRequests.get(projectId, request.id)).toEqual(request);
      expect(await harness.cancelRequests.open(projectId)).toEqual(request);
      expect(await harness.cancelRequests.latest(projectId)).toEqual(request);
      expect(
        await run(() => harness.cancelRequests.get(projectId, request.id, { forUpdate: true })),
      ).toEqual(request);
      expect(await run(() => harness.cancelRequests.open(projectId, { forUpdate: true }))).toEqual(
        request,
      );
      // Only in its own project.
      const other = await project();
      expect(await harness.cancelRequests.get(other, request.id)).toBeNull();
      expect(await harness.cancelRequests.open(other)).toBeNull();
      expect(await harness.cancelRequests.latest(other)).toBeNull();
    });

    it('adds the approvals a request gains, in order, and never takes one back', async () => {
      const projectId = await project();
      const request = asked(projectId);
      await run(() => harness.cancelRequests.insert(request));
      const graces = approvedBy(request, grace, minutes(5));
      await run(() => harness.cancelRequests.update(graces));
      const all = approvedBy(graces, linus, minutes(10));
      await run(() => harness.cancelRequests.update(all));
      expect(await harness.cancelRequests.get(projectId, request.id)).toEqual(all);

      // Saving an older copy keeps every approval.
      await run(() => harness.cancelRequests.update({ ...graces, version: all.version + 1 }));
      expect((await harness.cancelRequests.get(projectId, request.id))?.approvals).toEqual(
        all.approvals,
      );
    });

    it('keeps how a request ended', async () => {
      const projectId = await project();
      for (const changes of [
        { status: 'approved', decidedBy: grace },
        { status: 'declined', decidedBy: grace },
        { status: 'withdrawn', decidedBy: ada },
        { status: 'lapsed', decidedBy: null, lapseReason: 'member_joined' },
      ] as const) {
        const request = asked(projectId);
        await run(() => harness.cancelRequests.insert(request));
        const done = ended(request, changes);
        await run(() => harness.cancelRequests.update(done));
        expect(await harness.cancelRequests.get(projectId, request.id)).toEqual(done);
        expect(await harness.cancelRequests.open(projectId)).toBeNull();
        expect(await harness.cancelRequests.latest(projectId)).toEqual(done);
      }
    });

    it('keeps one open request per project, and any number that ended', async () => {
      const projectId = await project();
      const first = asked(projectId);
      await run(() => harness.cancelRequests.insert(first));
      const second = asked(projectId, minutes(1));
      const refused = await run(() => harness.cancelRequests.insert(second)).catch(
        (error: unknown) => error,
      );
      expect(refused).toBeInstanceOf(Conflict);
      expect(refused).toMatchObject({ code: 'cancel_request_open' });
      expect(await harness.cancelRequests.get(projectId, second.id)).toBeNull();

      await run(() =>
        harness.cancelRequests.update(ended(first, { status: 'declined', decidedBy: grace })),
      );
      await run(() => harness.cancelRequests.insert(second));
      expect(await harness.cancelRequests.open(projectId)).toEqual(second);
      expect(await harness.cancelRequests.latest(projectId)).toEqual(second);
      // Another project has its own.
      const other = asked(await project(), minutes(2));
      await run(() => harness.cancelRequests.insert(other));
      expect(await harness.cancelRequests.latest(projectId)).toEqual(second);
    });

    it('changes requests and warnings only in a unit of work', async () => {
      const projectId = await project();
      const request = asked(projectId);
      await expect(harness.cancelRequests.insert(request)).rejects.toBeInstanceOf(
        UnitOfWorkRequiredError,
      );
      await run(() => harness.cancelRequests.insert(request));
      await expect(
        harness.cancelRequests.update(approvedBy(request, grace, minutes(1))),
      ).rejects.toBeInstanceOf(UnitOfWorkRequiredError);
      await expect(
        harness.warnings.record(projectId, '2027-08-30', { days: 30, sentOn: '2027-07-31' }, at),
      ).rejects.toBeInstanceOf(UnitOfWorkRequiredError);
    });

    it('keeps each warning once per project, date and days before it', async () => {
      const projectId = await project();
      const record = (shipBy: string, days: 30 | 7, sentOn: string) =>
        run(() => harness.warnings.record(projectId, shipBy, { days, sentOn }, minutes(1)));

      expect(await harness.warnings.sent(projectId, '2027-08-30')).toEqual([]);
      expect(await record('2027-08-30', 30, '2027-07-31')).toBe(true);
      expect(await record('2027-08-30', 30, '2027-08-01')).toBe(false);
      expect(await record('2027-08-30', 7, '2027-08-23')).toBe(true);
      // A new date, after an amendment, is warned of afresh.
      expect(await record('2027-09-29', 30, '2027-08-30')).toBe(true);

      expect(await harness.warnings.sent(projectId, '2027-08-30')).toEqual([
        { days: 30, sentOn: '2027-07-31' },
        { days: 7, sentOn: '2027-08-23' },
      ]);
      expect(await harness.warnings.sent(projectId, '2027-09-29')).toEqual([
        { days: 30, sentOn: '2027-08-30' },
      ]);
      expect(await harness.warnings.sent(await project(), '2027-08-30')).toEqual([]);
    });
  });
}
