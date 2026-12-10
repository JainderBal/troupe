import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Project } from '../../src/domain/projects.js';
import type { Review } from '../../src/domain/reviews.js';
import type { ReviewPolicy, Revision, Submission } from '../../src/domain/submissions.js';
import type { Task } from '../../src/domain/tasks.js';
import type { ProjectRepository } from '../../src/repositories/projects.js';
import type { SubmissionQuery, SubmissionRepository } from '../../src/repositories/submissions.js';
import type { TaskRepository } from '../../src/repositories/tasks.js';
import type { UserRepository } from '../../src/repositories/users.js';

export interface SubmissionHarness {
  readonly submissions: SubmissionRepository;
  /** For the people, projects and tasks that submissions belong to. */
  readonly users: UserRepository;
  readonly projects: ProjectRepository;
  readonly tasks: TaskRepository;
}

/** Task numbers, unique in each project as Postgres requires. */
let taskNumbers = 0;

const CUT = 'https://youtu.be/nightmarket';

/** The contract every store of submissions (#33) passes, each test on an empty one. */
export function submissionContract(name: string, create: () => Promise<SubmissionHarness>): void {
  describe(`SubmissionRepository contract (${name})`, () => {
    let harness: SubmissionHarness;
    let submissions: SubmissionRepository;
    let grace: string;
    let alan: string;
    let film: string;
    /** Tasks of the film. */
    let trailer: string;
    let teaser: string;
    const at = new Date('2026-12-09T10:00:00.000Z');
    const minutes = (n: number) => new Date(at.getTime() + n * 60_000);
    let sequence = 0;

    beforeEach(async () => {
      harness = await create();
      ({ submissions } = harness);
      grace = await person();
      alan = await person();
      film = await project(grace);
      trailer = await task(film, grace);
      teaser = await task(film, grace);
    });

    /** Time-ordered ids, like production's UUIDv7 ones. */
    function nextId(): string {
      sequence += 1;
      return `00000000-0000-7000-8000-${sequence.toString(16).padStart(12, '0')}`;
    }

    async function person(): Promise<string> {
      const id = randomUUID();
      await harness.users.provision({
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
        title: 'Night Market',
        description: null,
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
        createdBy,
        createdAt: at,
        updatedAt: at,
        version: 1,
      };
      await harness.projects.insert(created);
      return created.id;
    }

    async function task(projectId: string, assigneeId: string): Promise<string> {
      const created: Task = {
        id: nextId(),
        projectId,
        number: (taskNumbers += 1),
        title: 'Cut the trailer',
        description: null,
        kind: 'work',
        assigneeId,
        dueDate: null,
        status: 'in_review',
        blockedReason: null,
        doneAt: null,
        priority: 'normal',
        labels: [],
        rank: 'i',
        deliverableKey: null,
        requiresReview: true,
        createdBy: assigneeId,
        createdAt: at,
        updatedAt: at,
        version: 1,
      };
      await harness.tasks.insert(created);
      return created.id;
    }

    function submission(overrides: Partial<Submission> = {}): Submission {
      return {
        id: nextId(),
        projectId: film,
        taskId: trailer,
        deliverableKey: 'trailer',
        submittedBy: grace,
        status: 'open',
        currentRevision: 1,
        withdrawnReason: null,
        createdAt: at,
        updatedAt: at,
        version: 1,
        ...overrides,
      };
    }

    function revision(of: Submission, number = 1, overrides: Partial<Revision> = {}): Revision {
      return {
        submissionId: of.id,
        number,
        note: 'The cut, 1:12.',
        links: [CUT],
        assetIds: [],
        via: 'web',
        submittedAt: of.updatedAt,
        ...overrides,
      };
    }

    /** Hands in a submission with its first revision. */
    async function opened(overrides: Partial<Submission> = {}): Promise<Submission> {
      const created = submission(overrides);
      await submissions.insert(created, revision(created));
      return created;
    }

    function withdrawn(current: Submission): Submission {
      return {
        ...current,
        status: 'withdrawn',
        withdrawnReason: 'withdrawn',
        updatedAt: minutes(30),
        version: current.version + 1,
      };
    }

    /** An approval of its latest revision, by `reviewerId`, ten minutes in. */
    function reviewOf(of: Submission, reviewerId: string, overrides: Partial<Review> = {}): Review {
      return {
        id: nextId(),
        submissionId: of.id,
        revision: of.currentRevision,
        reviewerId,
        decision: 'approve',
        comment: null,
        selfApproval: false,
        createdAt: minutes(10),
        ...overrides,
      };
    }

    const query = (overrides: Partial<SubmissionQuery> = {}): SubmissionQuery => ({
      status: null,
      taskId: null,
      submittedBy: null,
      before: null,
      limit: 50,
      ...overrides,
    });

    it('keeps a submission with its first revision, as it was handed in', async () => {
      const created = submission({ deliverableKey: null });
      const first = revision(created, 1, {
        note: null,
        links: [CUT, 'https://example.com/stills'],
        assetIds: [randomUUID(), randomUUID()],
        via: 'claude_code',
      });

      await submissions.insert(created, first);

      expect(await submissions.get(film, created.id)).toEqual(created);
      expect(await submissions.revisions(created.id)).toEqual([first]);
      expect(await submissions.get(await project(grace), created.id)).toBeNull();
      expect(await submissions.get(film, randomUUID())).toBeNull();
      expect(await submissions.revisions(randomUUID())).toEqual([]);
    });

    it('saves a new state, with a new revision when it has one, the latest first', async () => {
      const created = await opened();
      const revised: Submission = {
        ...created,
        currentRevision: 2,
        updatedAt: minutes(5),
        version: 2,
      };
      const second = revision(revised, 2, { note: null, links: ['https://youtu.be/short'] });

      await submissions.update(revised, second);
      const asked: Submission = {
        ...revised,
        status: 'changes_requested',
        updatedAt: minutes(6),
        version: 3,
      };
      await submissions.update(asked);

      expect(await submissions.get(film, created.id)).toEqual(asked);
      expect(await submissions.revisions(created.id)).toEqual([second, revision(created)]);
      await expect(submissions.update(submission())).rejects.toMatchObject({
        kind: 'not_found',
        code: 'submission_not_found',
      });
    });

    it('finds the work under way on a task, and what someone has under way, oldest first', async () => {
      const onTrailer = await opened({ createdAt: minutes(2) });
      const onTeaser = await opened({
        taskId: teaser,
        status: 'changes_requested',
        createdAt: minutes(1),
      });

      expect(await submissions.active(film, trailer)).toEqual(onTrailer);
      expect(await submissions.activeBy(film, grace)).toEqual([onTeaser, onTrailer]);
      expect(await submissions.activeBy(film, alan)).toEqual([]);

      await submissions.update(withdrawn(onTrailer));

      expect(await submissions.active(film, trailer)).toBeNull();
      expect(await submissions.activeBy(film, grace)).toEqual([onTeaser]);
      const other = await project(grace);
      expect(await submissions.active(other, teaser)).toBeNull();
      expect(await submissions.activeBy(other, grace)).toEqual([]);
    });

    it('lists all a person handed in, withdrawn too, oldest first, and no one else (#58)', async () => {
      const first = await opened({ createdAt: minutes(1) });
      const onTeaser = await opened({ taskId: teaser, createdAt: minutes(2) });
      await submissions.update(withdrawn(first));
      const again = await opened({ createdAt: minutes(3) });

      expect(await submissions.listBy(grace)).toEqual([withdrawn(first), onTeaser, again]);
      expect(await submissions.listBy(alan)).toEqual([]);
    });

    it('takes one submission under way per task, and another once it is withdrawn', async () => {
      const first = await opened();

      await expect(opened({ status: 'changes_requested' })).rejects.toThrow();
      await submissions.update(withdrawn(first));
      const second = await opened();

      expect(await submissions.active(film, trailer)).toEqual(second);
    });

    it('keeps a task whose work was not withdrawn: under way, or approved', async () => {
      expect(await submissions.hasKept(film, trailer)).toBe(false);
      const first = await opened();
      expect(await submissions.hasKept(film, trailer)).toBe(true);

      await submissions.update({ ...withdrawn(first), withdrawnReason: 'reassigned' });
      expect(await submissions.hasKept(film, trailer)).toBe(false);

      await opened({ status: 'approved' });
      expect(await submissions.hasKept(film, trailer)).toBe(true);
      expect(await submissions.hasKept(film, teaser)).toBe(false);
    });

    it('lists the newest first, ties by id, filtered, from before a position', async () => {
      const oldest = await opened({ createdAt: minutes(1) });
      await submissions.update(withdrawn(oldest));
      const open = await opened({ createdAt: minutes(2) });
      const approved = await opened({
        taskId: teaser,
        submittedBy: alan,
        status: 'approved',
        createdAt: minutes(2),
      });
      const elsewhere = await project(grace);
      await opened({ projectId: elsewhere, taskId: await task(elsewhere, grace) });
      const ids = async (overrides: Partial<SubmissionQuery>) =>
        (await submissions.list(film, query(overrides))).map(({ id }) => id);

      expect(await ids({})).toEqual([approved.id, open.id, oldest.id]);
      expect(await ids({ status: 'open' })).toEqual([open.id]);
      expect(await ids({ status: 'withdrawn' })).toEqual([oldest.id]);
      expect(await ids({ taskId: trailer })).toEqual([open.id, oldest.id]);
      expect(await ids({ submittedBy: alan })).toEqual([approved.id]);
      expect(await ids({ taskId: trailer, submittedBy: alan })).toEqual([]);
      // One more than asked for, so the service knows there is a next page.
      expect(await ids({ limit: 1 })).toEqual([approved.id, open.id]);
      expect(await ids({ before: { createdAt: minutes(2), id: approved.id } })).toEqual([
        open.id,
        oldest.id,
      ]);
      expect(await ids({ before: { createdAt: minutes(2), id: open.id } })).toEqual([oldest.id]);
      expect(await submissions.list(film, query({ status: 'open' }))).toEqual([open]);
    });

    it('keeps each review as it was given, the latest first, and one approval per owner and revision', async () => {
      const created = await opened();
      const changes = reviewOf(created, alan, {
        decision: 'request_changes',
        comment: 'Tighten the start.',
        createdAt: minutes(1),
      });
      await submissions.insertReview(changes);
      const revised: Submission = {
        ...created,
        currentRevision: 2,
        updatedAt: minutes(2),
        version: 2,
      };
      await submissions.update(revised, revision(revised, 2));
      const approval = reviewOf(revised, alan, { createdAt: minutes(3) });
      const own = reviewOf(revised, grace, {
        comment: 'Mine.',
        selfApproval: true,
        createdAt: minutes(3),
      });
      await submissions.insertReview(approval);
      await submissions.insertReview(own);

      // The same moment: the later id first.
      expect(await submissions.reviews(created.id)).toEqual([own, approval, changes]);
      await expect(
        submissions.insertReview(reviewOf(revised, alan, { createdAt: minutes(4) })),
      ).rejects.toMatchObject({ kind: 'conflict', code: 'already_approved' });
      // Asking for changes after approving, or approving an earlier revision, is no second approval.
      await submissions.insertReview(
        reviewOf(revised, alan, {
          decision: 'request_changes',
          comment: 'One more thing.',
          createdAt: minutes(5),
        }),
      );
      await submissions.insertReview(
        reviewOf(created, alan, { revision: 1, createdAt: minutes(6) }),
      );
      expect(await submissions.reviews(created.id)).toHaveLength(5);
      expect(await submissions.reviews(randomUUID())).toEqual([]);
    });

    it('finds the work open for review, oldest first, and approved work with the revision approved', async () => {
      const later = await opened({ createdAt: minutes(2) });
      const earlier = await opened({ taskId: teaser, createdAt: minutes(1) });
      await opened({ taskId: await task(film, grace), status: 'changes_requested' });
      const elsewhere = await project(grace);
      await opened({ projectId: elsewhere, taskId: await task(elsewhere, grace) });

      expect(await submissions.open(film)).toEqual([earlier, later]);
      expect(await submissions.approved(film)).toEqual([]);

      const revised: Submission = {
        ...later,
        currentRevision: 2,
        updatedAt: minutes(3),
        version: 2,
      };
      const second = revision(revised, 2, { links: ['https://youtu.be/short'] });
      await submissions.update(revised, second);
      const laterApproved: Submission = {
        ...revised,
        status: 'approved',
        updatedAt: minutes(5),
        version: 3,
      };
      await submissions.update(laterApproved);
      const earlierApproved: Submission = {
        ...earlier,
        status: 'approved',
        updatedAt: minutes(4),
        version: 2,
      };
      await submissions.update(earlierApproved);

      expect(await submissions.open(film)).toEqual([]);
      // The earliest approved first, each with its last revision.
      expect(await submissions.approved(film)).toEqual([
        { submission: earlierApproved, revision: revision(earlier) },
        { submission: laterApproved, revision: second },
      ]);
      expect(await submissions.approved(elsewhere)).toEqual([]);
    });

    it('keeps the review policy its owners changed, each project its own', async () => {
      expect(await submissions.reviewPolicy(film)).toBeNull();
      const policy: ReviewPolicy = {
        projectId: film,
        requiredOwnerApprovals: 2,
        allowSoleOwnerSelfApproval: false,
        updatedBy: grace,
        updatedAt: at,
        version: 2,
      };

      await submissions.saveReviewPolicy(policy);
      expect(await submissions.reviewPolicy(film)).toEqual(policy);

      const changed: ReviewPolicy = {
        ...policy,
        requiredOwnerApprovals: 1,
        updatedBy: alan,
        updatedAt: minutes(5),
        version: 3,
      };
      await submissions.saveReviewPolicy(changed);
      expect(await submissions.reviewPolicy(film)).toEqual(changed);
      expect(await submissions.reviewPolicy(await project(grace))).toBeNull();
    });

    it("keeps each revision's escalation once", async () => {
      const created = await opened();
      const escalation = {
        submissionId: created.id,
        revision: 1,
        escalatedBy: grace,
        codes: ['deliverable_not_agreed'],
        createdAt: minutes(20),
      };

      await submissions.insertEscalation(escalation);

      expect(await submissions.escalation(created.id, 1)).toEqual(escalation);
      expect(await submissions.escalation(created.id, 2)).toBeNull();
      await expect(
        submissions.insertEscalation({ ...escalation, createdAt: minutes(25) }),
      ).rejects.toMatchObject({ kind: 'conflict', code: 'already_escalated' });
      expect(await submissions.escalation(created.id, 1)).toEqual(escalation);
    });

    it('goes with its task, and everything with its project', async () => {
      const onTrailer = await opened();
      await submissions.insertReview(
        reviewOf(onTrailer, alan, { decision: 'request_changes', comment: 'Shorter.' }),
      );
      const escalated = (of: Submission) => ({
        submissionId: of.id,
        revision: 1,
        escalatedBy: grace,
        codes: ['deliverable_not_agreed'],
        createdAt: minutes(20),
      });
      await submissions.insertEscalation(escalated(onTrailer));
      await submissions.update(withdrawn(onTrailer));
      const onTeaser = await opened({ taskId: teaser });
      await submissions.insertReview(reviewOf(onTeaser, alan));
      await submissions.insertEscalation(escalated(onTeaser));
      await submissions.saveReviewPolicy({
        projectId: film,
        requiredOwnerApprovals: 1,
        allowSoleOwnerSelfApproval: false,
        updatedBy: grace,
        updatedAt: at,
        version: 2,
      });

      await harness.tasks.delete(film, trailer);

      expect(await submissions.get(film, onTrailer.id)).toBeNull();
      expect(await submissions.revisions(onTrailer.id)).toEqual([]);
      expect(await submissions.reviews(onTrailer.id)).toEqual([]);
      expect(await submissions.escalation(onTrailer.id, 1)).toBeNull();
      expect(await submissions.get(film, onTeaser.id)).toEqual(onTeaser);
      expect(await submissions.reviews(onTeaser.id)).toHaveLength(1);
      expect(await submissions.escalation(onTeaser.id, 1)).not.toBeNull();

      await harness.projects.delete(film);

      expect(await submissions.get(film, onTeaser.id)).toBeNull();
      expect(await submissions.revisions(onTeaser.id)).toEqual([]);
      expect(await submissions.reviews(onTeaser.id)).toEqual([]);
      expect(await submissions.escalation(onTeaser.id, 1)).toBeNull();
      expect(await submissions.reviewPolicy(film)).toBeNull();
    });
  });
}
