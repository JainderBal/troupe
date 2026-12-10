import { beforeEach, describe, expect, it } from 'vitest';
import type { Project } from '../domain/projects.js';
import type { Task } from '../domain/tasks.js';
import type { DeliverableInput } from '../domain/terms.js';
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
const NOT_AGREED = ['deliverable_not_agreed'];

describe('CheckService', () => {
  let clock: FixedClock;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  /** Owns the film. */
  let ada: Actor;
  /** Cuts the trailer and the clips. */
  let grace: Actor;
  /** Members, made owners where a test needs more owners. */
  let alan: Actor;
  let linus: Actor;
  let film: Project;
  let memberships: Map<string, string>;
  /** Grace's deliverables in the agreed terms: the trailer, and three clips. */
  let trailerKey: string;
  let clipsKey: string;
  /** Grace's task, at work, that needs review, for the trailer. */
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
    memberships = new Map();
    for (const actor of [grace, alan, linus]) {
      memberships.set(actor.userId, (await addMember(memory, film.id, actor.userId)).id);
    }
    const keys = await agree(1, [
      { userId: grace.userId, description: 'Cut the trailer' },
      { userId: grace.userId, description: 'Cut three clips', quantity: 3 },
    ]);
    [trailerKey, clipsKey] = [keys[0]!, keys[1]!];
    trailer = await memory.tasks.create(ada, film.id, {
      title: 'Cut the trailer',
      assigneeId: grace.userId,
      deliverableKey: trailerKey,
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

  /**
   * Ada proposes terms as version `version`, built on version 1 after the first, with these
   * deliverables; the others accept them, and they come into force. Returns their keys.
   */
  async function agree(version: number, deliverables: DeliverableInput[]): Promise<string[]> {
    await memory.terms.propose(ada, film.id, {
      ...(version === 1 ? {} : { basedOnVersion: 1 }),
      deliverables,
      split: [
        { userId: ada.userId, bps: 4_000 },
        { userId: grace.userId, bps: 3_000 },
        { userId: alan.userId, bps: 2_000 },
        { userId: linus.userId, bps: 1_000 },
      ],
    });
    for (const actor of [grace, alan, linus]) await memory.terms.accept(actor, film.id, version);
    const agreement = await memory.agreementRepository.current(film.id);
    return agreement!.deliverables.map(({ key }) => key);
  }

  /** The agreement drops the trailer: only the clips are left. */
  function dropTheTrailer() {
    return agree(2, [
      { key: clipsKey, userId: grace.userId, description: 'Cut three clips', quantity: 3 },
    ]);
  }

  /** Ada makes them owners too. */
  async function owners(...actors: Actor[]): Promise<void> {
    for (const actor of actors) {
      await memory.members.changeRole(ada, film.id, memberships.get(actor.userId)!, 'owner');
    }
  }

  async function policy(requiredOwnerApprovals: number) {
    const current = await memory.submissions.reviewPolicy(ada, film.id);
    await memory.submissions.setReviewPolicy(
      ada,
      film.id,
      { requiredOwnerApprovals, allowSoleOwnerSelfApproval: true },
      current.version,
    );
  }

  function submit(links = [CUT]): Promise<SubmissionView> {
    return memory.submissions.submit(grace, film.id, trailer.id, { links });
  }

  function approve(actor: Actor, submissionId: string, revision = 1) {
    return memory.reviews.review(actor, film.id, submissionId, { revision, decision: 'approve' });
  }

  function findings(submissionId: string, actor = alan) {
    return memory.checks.findings(actor, film.id, submissionId);
  }

  async function status(submissionId: string) {
    return (await memory.submissionRepository.get(film.id, submissionId))?.status;
  }

  function events(type: string) {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()]
      .filter((event) => event.type === type)
      .map(({ actorId, via, payload }) => ({ actorId, via, payload }));
  }

  async function rejection(promise: Promise<unknown>): Promise<unknown> {
    try {
      await promise;
    } catch (error) {
      return error;
    }
    throw new Error('expected a refusal');
  }

  describe('findings', () => {
    it("reads the latest revision under the agreement in force, in the project's time zone", async () => {
      const late = await memory.tasks.update(ada, film.id, trailer.id, trailer.version, {
        dueDate: '2026-12-08',
      });
      trailer = late;
      const { submission } = await submit();

      const checks = await findings(submission.id);

      expect(checks).toEqual({
        submissionId: submission.id,
        revision: 1,
        deliverable: {
          key: trailerKey,
          userId: grace.userId,
          description: 'Cut the trailer',
          quantity: 1,
          dueDate: null,
        },
        findings: [
          {
            source: 'rules',
            severity: 'warning',
            code: 'past_task_due_date',
            message: "First handed in on 2026-12-09, after the task's due date, 2026-12-08.",
            target: null,
          },
          {
            source: 'rules',
            severity: 'info',
            code: 'link_unchecked',
            message: 'Troupe never opens links: check this one yourself.',
            target: 'links.0',
          },
        ],
        blocking: [],
        escalation: null,
        held: false,
        escalatedBy: null,
      });
    });

    it('reruns on a new revision, which may count for another deliverable', async () => {
      const { submission } = await submit();
      await dropTheTrailer();
      expect(await findings(submission.id)).toMatchObject({ blocking: NOT_AGREED, held: true });

      // Ada links the task to the clips, asks for changes, and Grace hands in two of the three.
      const task = await memory.tasks.get(ada, film.id, trailer.id);
      await memory.tasks.update(ada, film.id, trailer.id, task.version, {
        deliverableKey: clipsKey,
      });
      await memory.reviews.review(ada, film.id, submission.id, {
        revision: 1,
        decision: 'request_changes',
        comment: 'This counts for the clips now.',
      });
      await memory.submissions.revise(grace, film.id, submission.id, {
        links: [CUT, SHORTER_CUT],
      });

      expect(await findings(submission.id)).toMatchObject({
        revision: 2,
        deliverable: { key: clipsKey, quantity: 3 },
        findings: [
          {
            code: 'incomplete',
            message: 'This brings its deliverable to 2 of the 3 pieces it asks for.',
          },
          { code: 'link_unchecked', target: 'links.0' },
          { code: 'link_unchecked', target: 'links.1' },
        ],
        blocking: [],
        held: false,
      });
    });

    it('is for the people who work in the project', async () => {
      const { submission } = await submit();
      const barbara = await signIn('barbara');

      await expect(findings(submission.id, barbara)).rejects.toMatchObject({
        code: 'project_not_found',
      });
      await expect(findings(film.id)).rejects.toMatchObject({ code: 'submission_not_found' });
      await expect(findings('not-an-id')).rejects.toMatchObject({
        code: 'submission_not_found',
      });
      // Agents read them too.
      expect(await findings(submission.id, agent(alan))).toMatchObject({ revision: 1 });
    });
  });

  describe('the approval gate', () => {
    it('refuses an approval while the rules hold the work, and records nothing', async () => {
      const { submission } = await submit();
      await dropTheTrailer();

      const refused = await rejection(approve(ada, submission.id));

      expect(refused).toMatchObject({
        kind: 'invalid_state',
        code: 'blocking_findings',
        details: { codes: NOT_AGREED },
      });
      expect(await memory.submissionRepository.reviews(submission.id)).toEqual([]);
      expect(events('submission.approved')).toEqual([]);
      expect(await status(submission.id)).toBe('open');
    });

    it('never holds asking for changes', async () => {
      const { submission } = await submit();
      await dropTheTrailer();

      const outcome = await memory.reviews.review(ada, film.id, submission.id, {
        revision: 1,
        decision: 'request_changes',
        comment: 'Link it to the clips.',
      });

      expect(outcome.submission.submission.status).toBe('changes_requested');
    });

    it('approves escalated work as usual, recording what the approval overrode', async () => {
      const { submission } = await submit();
      await dropTheTrailer();

      const escalated = await memory.checks.escalate(grace, film.id, submission.id);

      expect(escalated.submission.submission.status).toBe('open');
      expect(escalated.checks).toMatchObject({
        blocking: NOT_AGREED,
        held: false,
        escalation: {
          submissionId: submission.id,
          revision: 1,
          escalatedBy: grace.userId,
          codes: NOT_AGREED,
        },
        escalatedBy: { id: grace.userId },
      });
      expect(events('submission.escalated')).toEqual([
        {
          actorId: grace.userId,
          via: 'web',
          payload: {
            submissionId: submission.id,
            taskId: trailer.id,
            title: 'Cut the trailer',
            revision: 1,
            submittedBy: grace.userId,
            codes: NOT_AGREED,
          },
        },
      ]);

      const approved = await approve(ada, submission.id);

      expect(approved.submission.submission.status).toBe('approved');
      expect(events('submission.approved')[0]).toMatchObject({
        actorId: ada.userId,
        payload: { approvedBy: [ada.userId], overrode: NOT_AGREED },
      });
    });

    it('checks a new revision afresh: an escalation holds for its revision only', async () => {
      const { submission } = await submit();
      await dropTheTrailer();
      await memory.checks.escalate(grace, film.id, submission.id);
      await memory.reviews.review(ada, film.id, submission.id, {
        revision: 1,
        decision: 'request_changes',
        comment: 'A shorter cut, please.',
      });
      await memory.submissions.revise(grace, film.id, submission.id, { links: [SHORTER_CUT] });

      expect(await findings(submission.id)).toMatchObject({
        revision: 2,
        escalation: null,
        held: true,
      });
      await expect(approve(ada, submission.id, 2)).rejects.toMatchObject({
        code: 'blocking_findings',
      });
      expect(
        (await memory.checks.escalate(grace, film.id, submission.id)).checks.escalation,
      ).toMatchObject({ revision: 2 });
    });
  });

  describe('escalate', () => {
    it("is its submitter's, by hand", async () => {
      const { submission } = await submit();
      await dropTheTrailer();

      for (const actor of [ada, alan]) {
        await expect(memory.checks.escalate(actor, film.id, submission.id)).rejects.toMatchObject({
          kind: 'forbidden',
          code: 'not_allowed',
        });
      }
      await expect(
        memory.checks.escalate(agent(grace), film.id, submission.id),
      ).rejects.toMatchObject({ kind: 'forbidden', code: 'agent_not_allowed' });
    });

    it('needs something blocking, once per revision, while the work is open', async () => {
      const { submission } = await submit();

      await expect(memory.checks.escalate(grace, film.id, submission.id)).rejects.toMatchObject({
        kind: 'invalid_state',
        code: 'nothing_to_escalate',
      });

      await dropTheTrailer();
      await memory.checks.escalate(grace, film.id, submission.id);
      await expect(memory.checks.escalate(grace, film.id, submission.id)).rejects.toMatchObject({
        kind: 'conflict',
        code: 'already_escalated',
      });

      await memory.reviews.review(ada, film.id, submission.id, {
        revision: 1,
        decision: 'request_changes',
        comment: 'A shorter cut, please.',
      });
      await expect(memory.checks.escalate(grace, film.id, submission.id)).rejects.toMatchObject({
        code: 'changes_requested',
      });

      await memory.submissions.withdraw(grace, film.id, submission.id);
      await expect(memory.checks.escalate(grace, film.id, submission.id)).rejects.toMatchObject({
        code: 'submission_closed',
      });
      expect(events('submission.escalated')).toHaveLength(1);
    });
  });

  describe('approvals already given', () => {
    /**
     * Two of the three owners must approve. Ada approves while nothing holds the trailer; then
     * the agreement drops it, and one approval is asked for: enough, but held.
     */
    async function heldWithEnough() {
      await owners(alan, linus);
      await policy(2);
      const { submission } = await submit();
      await approve(ada, submission.id);
      await dropTheTrailer();
      await policy(1);
      expect(await status(submission.id)).toBe('open');
      return submission;
    }

    it('approve held work once its submitter escalates it', async () => {
      const submission = await heldWithEnough();

      const escalated = await memory.checks.escalate(grace, film.id, submission.id);

      expect(escalated.submission.submission.status).toBe('approved');
      expect(escalated.submission.task.status).toBe('done');
      expect(escalated.checks).toMatchObject({ held: false, escalation: { codes: NOT_AGREED } });
      expect(events('submission.approved')).toEqual([
        {
          actorId: grace.userId,
          via: 'system',
          payload: expect.objectContaining({
            approvedBy: [ada.userId],
            reviewId: null,
            overrode: NOT_AGREED,
          }) as Record<string, unknown>,
        },
      ]);
    });

    it('approve held work once an agreement in force has its deliverable again', async () => {
      const submission = await heldWithEnough();

      // Built on version 1, the terms keep the trailer's key.
      await agree(3, [
        { key: trailerKey, userId: grace.userId, description: 'Cut the trailer' },
        { key: clipsKey, userId: grace.userId, description: 'Cut three clips', quantity: 3 },
      ]);

      expect(await status(submission.id)).toBe('approved');
      expect(events('submission.approved')).toEqual([
        {
          actorId: linus.userId,
          via: 'system',
          payload: expect.objectContaining({
            approvedBy: [ada.userId],
            overrode: [],
          }) as Record<string, unknown>,
        },
      ]);
    });
  });
});
