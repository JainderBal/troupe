import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AgentReview, AgentReviewRequest } from '../../src/domain/agent-reviews.js';
import type { Project } from '../../src/domain/projects.js';
import type { Submission, SubmissionStatus } from '../../src/domain/submissions.js';
import type { Task } from '../../src/domain/tasks.js';
import type { AgentReviewRepository } from '../../src/repositories/agent-reviews.js';
import type { ProjectRepository } from '../../src/repositories/projects.js';
import type { SubmissionRepository } from '../../src/repositories/submissions.js';
import type { TaskRepository } from '../../src/repositories/tasks.js';
import type { UserRepository } from '../../src/repositories/users.js';

export interface AgentReviewHarness {
  readonly agentReviews: AgentReviewRepository;
  /** For the people, projects, tasks and submissions that reviews belong to. */
  readonly submissions: SubmissionRepository;
  readonly users: UserRepository;
  readonly projects: ProjectRepository;
  readonly tasks: TaskRepository;
}

/** Task numbers, unique in each project as Postgres requires. */
let taskNumbers = 0;

const CUT = 'https://youtu.be/nightmarket';

/** The contract every store of Claude Code reviews (#35) passes, each test on an empty one. */
export function agentReviewContract(name: string, create: () => Promise<AgentReviewHarness>): void {
  describe(`AgentReviewRepository contract (${name})`, () => {
    let harness: AgentReviewHarness;
    let agentReviews: AgentReviewRepository;
    let grace: string;
    let alan: string;
    let linus: string;
    let film: string;
    const at = new Date('2026-12-09T10:00:00.000Z');
    const minutes = (n: number) => new Date(at.getTime() + n * 60_000);
    let sequence = 0;

    beforeEach(async () => {
      harness = await create();
      ({ agentReviews } = harness);
      [grace, alan, linus] = [await person(), await person(), await person()];
      film = await project(grace);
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

    /** Grace's work on a new task of `projectId`, handed in with one revision, in `status`. */
    async function handedIn(
      projectId = film,
      status: SubmissionStatus = 'open',
    ): Promise<Submission> {
      const task: Task = {
        id: nextId(),
        projectId,
        number: (taskNumbers += 1),
        title: 'Cut the trailer',
        description: null,
        kind: 'work',
        assigneeId: grace,
        dueDate: null,
        status: 'in_review',
        blockedReason: null,
        doneAt: null,
        priority: 'normal',
        labels: [],
        rank: 'i',
        deliverableKey: null,
        requiresReview: true,
        createdBy: grace,
        createdAt: at,
        updatedAt: at,
        version: 1,
      };
      await harness.tasks.insert(task);
      const submission: Submission = {
        id: nextId(),
        projectId,
        taskId: task.id,
        deliverableKey: null,
        submittedBy: grace,
        status,
        currentRevision: 1,
        withdrawnReason: status === 'withdrawn' ? 'withdrawn' : null,
        createdAt: at,
        updatedAt: at,
        version: 1,
      };
      await harness.submissions.insert(submission, {
        submissionId: submission.id,
        number: 1,
        note: null,
        links: [CUT],
        assetIds: [],
        via: 'claude_code',
        submittedAt: at,
      });
      return submission;
    }

    function requestFor(of: Submission, minute = 0): AgentReviewRequest {
      return { id: nextId(), submissionId: of.id, requestedBy: grace, createdAt: minutes(minute) };
    }

    function reviewOf(of: Submission, reviewerId: string, minute = 10): AgentReview {
      return {
        id: nextId(),
        submissionId: of.id,
        revision: of.currentRevision,
        reviewerId,
        verdict: 'fail',
        findings: [
          {
            source: 'agent',
            severity: 'blocking',
            code: 'wrong_aspect_ratio',
            message: 'It is 4:3.',
            target: 'cut.mp4',
          },
          {
            source: 'agent',
            severity: 'info',
            code: 'loudness',
            message: '-14 LUFS.',
            target: null,
          },
        ],
        createdAt: minutes(minute),
      };
    }

    it('keeps one request per submission', async () => {
      const work = await handedIn();
      const request = requestFor(work);

      await agentReviews.insertRequest(request);

      expect(await agentReviews.request(work.id)).toEqual(request);
      expect(await agentReviews.request((await handedIn()).id)).toBeNull();
      await expect(agentReviews.insertRequest(requestFor(work, 5))).rejects.toMatchObject({
        kind: 'conflict',
        code: 'already_requested',
      });
      expect(await agentReviews.request(work.id)).toEqual(request);
    });

    it("lists a project's requests for work open for review, the oldest first, with the work", async () => {
      const later = await handedIn();
      const earlier = await handedIn();
      const sentBack = await handedIn(film, 'changes_requested');
      const elsewhere = await handedIn(await project(alan));
      await agentReviews.insertRequest(requestFor(later, 10));
      const first = requestFor(earlier, 5);
      await agentReviews.insertRequest(first);
      await agentReviews.insertRequest(requestFor(sentBack, 1));
      await agentReviews.insertRequest(requestFor(elsewhere, 1));
      // Work without a request is not listed.
      await handedIn();

      const open = await agentReviews.openRequests(film);

      expect(open.map(({ submission }) => submission.id)).toEqual([earlier.id, later.id]);
      expect(open[0]).toEqual({ request: first, submission: earlier });
    });

    it('keeps each review as posted, the latest first, once per member and revision', async () => {
      const work = await handedIn();
      const byAlan = reviewOf(work, alan, 10);
      const byLinus = { ...reviewOf(work, linus, 20), verdict: 'pass' as const, findings: [] };

      await agentReviews.insertReview(byAlan);
      await agentReviews.insertReview(byLinus);

      expect(await agentReviews.reviews(work.id)).toEqual([byLinus, byAlan]);
      expect(await agentReviews.reviews((await handedIn()).id)).toEqual([]);
      await expect(agentReviews.insertReview(reviewOf(work, alan, 30))).rejects.toMatchObject({
        kind: 'conflict',
        code: 'already_reviewed',
      });
      expect(await agentReviews.reviews(work.id)).toHaveLength(2);
    });

    it('goes with its submission and its task, and everything with its project', async () => {
      const onTrailer = await handedIn();
      const onTeaser = await handedIn();
      for (const work of [onTrailer, onTeaser]) {
        await agentReviews.insertRequest(requestFor(work));
        await agentReviews.insertReview(reviewOf(work, alan));
      }

      await harness.tasks.delete(film, onTrailer.taskId);

      expect(await agentReviews.request(onTrailer.id)).toBeNull();
      expect(await agentReviews.reviews(onTrailer.id)).toEqual([]);
      expect(await agentReviews.request(onTeaser.id)).not.toBeNull();
      expect(await agentReviews.reviews(onTeaser.id)).toHaveLength(1);

      await harness.projects.delete(film);

      expect(await agentReviews.request(onTeaser.id)).toBeNull();
      expect(await agentReviews.reviews(onTeaser.id)).toEqual([]);
      expect(await agentReviews.openRequests(film)).toEqual([]);
    });
  });
}
