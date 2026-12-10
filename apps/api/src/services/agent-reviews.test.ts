import { beforeEach, describe, expect, it } from 'vitest';
import type { AgentReviewInput } from '../domain/agent-reviews.js';
import type { Project } from '../domain/projects.js';
import type { Task } from '../domain/tasks.js';
import type { Actor } from '../domain/users.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import type { SubmissionView } from './submissions.js';

const CUT = 'https://youtu.be/nightmarket';
const SHORTER_CUT = 'https://youtu.be/nightmarket-short';

/** What a teammate's Claude Code finds, running ffprobe on the cut. */
const FAILING: AgentReviewInput = {
  revision: 1,
  verdict: 'fail',
  findings: [
    {
      severity: 'blocking',
      code: 'wrong_aspect_ratio',
      message: 'It is 4:3; the trailer is 16:9.',
      target: 'trailer.mp4',
    },
    { severity: 'info', code: 'loudness', message: 'Integrated loudness is -14 LUFS.' },
  ],
};

describe('AgentReviewService', () => {
  let clock: FixedClock;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  /** Owns the film. */
  let ada: Actor;
  /** Cuts the trailer. */
  let grace: Actor;
  /** Members whose Claude Code reviews it. */
  let alan: Actor;
  let linus: Actor;
  let film: Project;
  let trailer: Task;

  beforeEach(async () => {
    clock = new FixedClock('2026-12-09T10:00:00.000Z');
    const logger = new MemoryLogger();
    const ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    memory = createMemoryProjects(identity, { clock, ids, logger });
    [ada, grace, alan, linus] = [
      await signIn('ada'),
      await signIn('grace'),
      await signIn('alan'),
      await signIn('linus'),
    ];
    ({ project: film } = await memory.projects.create(ada, { title: 'Night Market' }));
    for (const actor of [grace, alan, linus]) await addMember(memory, film.id, actor.userId);
    trailer = await memory.tasks.create(ada, film.id, {
      title: 'Cut the trailer',
      assigneeId: grace.userId,
      requiresReview: true,
      status: 'in_progress',
    });
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  const agent = (actor: Actor): Actor => ({ ...actor, via: 'claude_code' });

  function submit(): Promise<SubmissionView> {
    return memory.submissions.submit(grace, film.id, trailer.id, { links: [CUT] });
  }

  function requestReviews(submissionId: string, actor = grace) {
    return memory.agentReviews.request(actor, film.id, submissionId);
  }

  function post(actor: Actor, submissionId: string, input: AgentReviewInput = FAILING) {
    return memory.agentReviews.review(agent(actor), film.id, submissionId, input);
  }

  async function waiting(actor: Actor): Promise<string[]> {
    return (await memory.agentReviews.requests(agent(actor), film.id)).map(
      ({ submission }) => submission.id,
    );
  }

  function events(type: string) {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()]
      .filter((event) => event.type === type)
      .map(({ actorId, via, audience, payload }) => ({ actorId, via, audience, payload }));
  }

  describe('request', () => {
    it('asks once, by its submitter or an owner, and gives the request made already after', async () => {
      const { submission } = await submit();

      const made = await requestReviews(submission.id);
      const again = await requestReviews(submission.id);
      const byOwner = await requestReviews(submission.id, ada);

      expect(made).toEqual({
        created: true,
        request: {
          id: made.request.id,
          submissionId: submission.id,
          requestedBy: grace.userId,
          createdAt: clock.now(),
        },
        requestedBy: expect.objectContaining({ id: grace.userId }) as unknown,
      });
      expect(again).toMatchObject({ created: false, request: made.request });
      expect(byOwner).toMatchObject({ created: false, request: made.request });
      expect(events('submission.review_requested')).toEqual([
        {
          actorId: grace.userId,
          via: 'web',
          audience: { kind: 'members' },
          payload: {
            submissionId: submission.id,
            taskId: trailer.id,
            title: 'Cut the trailer',
            revision: 1,
            submittedBy: grace.userId,
            requestId: made.request.id,
          },
        },
      ]);
    });

    it("is a person's, for their own work or as an owner, while it is under review", async () => {
      const { submission } = await submit();

      await expect(requestReviews(submission.id, alan)).rejects.toMatchObject({
        kind: 'forbidden',
        code: 'not_allowed',
      });
      await expect(requestReviews(submission.id, agent(grace))).rejects.toMatchObject({
        kind: 'forbidden',
        code: 'agent_not_allowed',
      });
      await memory.submissions.withdraw(grace, film.id, submission.id);
      await expect(requestReviews(submission.id)).rejects.toMatchObject({
        kind: 'invalid_state',
        code: 'submission_closed',
      });
      await expect(requestReviews(trailer.id)).rejects.toMatchObject({
        code: 'submission_not_found',
      });
    });
  });

  describe('requests', () => {
    it("lists the work open for review each member's Claude Code may still review", async () => {
      const { submission } = await submit();
      expect(await waiting(alan)).toEqual([]);
      await requestReviews(submission.id);

      const [open] = await memory.agentReviews.requests(agent(alan), film.id);

      expect(open).toMatchObject({
        request: { submissionId: submission.id, requestedBy: grace.userId },
        requestedBy: { id: grace.userId },
        submission: { id: submission.id, currentRevision: 1 },
        task: { id: trailer.id, title: 'Cut the trailer' },
        submitter: { id: grace.userId },
      });
      // Never the person's own work.
      expect(await waiting(grace)).toEqual([]);

      await post(alan, submission.id);

      expect(await waiting(alan)).toEqual([]);
      expect(await waiting(linus)).toEqual([submission.id]);
    });

    it('takes work out while changes are made, and puts its next revision back', async () => {
      const { submission } = await submit();
      await requestReviews(submission.id);
      await post(alan, submission.id);
      await memory.reviews.review(ada, film.id, submission.id, {
        revision: 1,
        decision: 'request_changes',
        comment: 'Fix the aspect ratio.',
      });

      expect(await waiting(linus)).toEqual([]);

      await memory.submissions.revise(grace, film.id, submission.id, { links: [SHORTER_CUT] });

      // A new revision resets the reviews: Alan's Claude Code may review this one too.
      expect(await waiting(alan)).toEqual([submission.id]);
      expect(await waiting(linus)).toEqual([submission.id]);
      expect(await post(alan, submission.id, { revision: 2, verdict: 'pass' })).toMatchObject({
        review: { revision: 2, verdict: 'pass', findings: [] },
      });
    });
  });

  describe('review', () => {
    it("keeps a teammate's Claude Code review as posted, and counts its findings", async () => {
      const { submission } = await submit();
      await requestReviews(submission.id);

      const posted = await post(alan, submission.id);

      expect(posted).toEqual({
        review: {
          id: posted.review.id,
          submissionId: submission.id,
          revision: 1,
          reviewerId: alan.userId,
          verdict: 'fail',
          findings: [
            {
              source: 'agent',
              severity: 'blocking',
              code: 'wrong_aspect_ratio',
              message: 'It is 4:3; the trailer is 16:9.',
              target: 'trailer.mp4',
            },
            {
              source: 'agent',
              severity: 'info',
              code: 'loudness',
              message: 'Integrated loudness is -14 LUFS.',
              target: null,
            },
          ],
          createdAt: clock.now(),
        },
        reviewer: expect.objectContaining({ id: alan.userId }) as unknown,
      });
      // The feed says how many findings of each kind, never their words.
      expect(events('submission.agent_reviewed')).toEqual([
        {
          actorId: alan.userId,
          via: 'claude_code',
          audience: { kind: 'members' },
          payload: {
            submissionId: submission.id,
            taskId: trailer.id,
            title: 'Cut the trailer',
            revision: 1,
            submittedBy: grace.userId,
            agentReviewId: posted.review.id,
            verdict: 'fail',
            findings: { blocking: 1, warning: 0, info: 1 },
          },
        },
      ]);
    });

    it('is advice: a failing review never holds an approval', async () => {
      const { submission } = await submit();
      await requestReviews(submission.id);
      await post(alan, submission.id);

      const outcome = await memory.reviews.review(ada, film.id, submission.id, {
        revision: 1,
        decision: 'approve',
      });

      expect(outcome.submission.submission.status).toBe('approved');
      expect(await memory.checks.findings(ada, film.id, submission.id)).toMatchObject({
        blocking: [],
        held: false,
      });
    });

    it("needs a request, someone else's work, its latest revision, and one review each", async () => {
      const { submission } = await submit();

      await expect(post(alan, submission.id)).rejects.toMatchObject({
        kind: 'invalid_state',
        code: 'review_not_requested',
      });
      await requestReviews(submission.id);
      await expect(post(grace, submission.id)).rejects.toMatchObject({
        kind: 'forbidden',
        code: 'own_submission',
      });
      await expect(post(alan, submission.id, { ...FAILING, revision: 2 })).rejects.toMatchObject({
        kind: 'conflict',
        code: 'stale_revision',
        details: { currentRevision: 1 },
      });
      await post(alan, submission.id);
      await expect(post(alan, submission.id)).rejects.toMatchObject({
        kind: 'conflict',
        code: 'already_reviewed',
      });
      await expect(
        post(alan, submission.id, { revision: 1, verdict: 'fail' }),
      ).rejects.toMatchObject({ kind: 'validation', code: 'agent_review_invalid' });
      await memory.reviews.review(ada, film.id, submission.id, {
        revision: 1,
        decision: 'approve',
      });
      await expect(post(linus, submission.id)).rejects.toMatchObject({
        code: 'submission_closed',
      });
      expect(events('submission.agent_reviewed')).toHaveLength(1);
    });

    it('needs someone who works in the project', async () => {
      const { submission } = await submit();
      await requestReviews(submission.id);
      const barbara = await signIn('barbara');

      await expect(post(barbara, submission.id)).rejects.toMatchObject({
        code: 'project_not_found',
      });
    });
  });

  describe('list', () => {
    it('gives the request and every revision’s reviews, the latest first', async () => {
      const { submission } = await submit();
      expect(await memory.agentReviews.list(ada, film.id, submission.id)).toEqual({
        request: null,
        reviews: [],
      });
      await requestReviews(submission.id);
      const first = await post(alan, submission.id);
      clock.advance({ minutes: 1 });
      const second = await post(linus, submission.id, { revision: 1, verdict: 'pass' });

      const view = await memory.agentReviews.list(ada, film.id, submission.id);

      expect(view.request).toMatchObject({
        request: { requestedBy: grace.userId },
        requestedBy: { id: grace.userId },
      });
      expect(view.reviews.map(({ review, reviewer }) => [review.id, reviewer?.id])).toEqual([
        [second.review.id, linus.userId],
        [first.review.id, alan.userId],
      ]);
    });
  });
});
