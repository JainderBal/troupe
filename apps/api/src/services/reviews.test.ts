import { beforeEach, describe, expect, it } from 'vitest';
import type { Project } from '../domain/projects.js';
import type { ReviewInput } from '../domain/reviews.js';
import type { Task, TaskStatus } from '../domain/tasks.js';
import type { Actor } from '../domain/users.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import type { ReviewOutcome } from './reviews.js';
import type { SubmissionView } from './submissions.js';
import type { NewTaskInput } from './tasks.js';

const CUT = 'https://youtu.be/nightmarket';
const SHORTER_CUT = 'https://youtu.be/nightmarket-short';
const CHANGES = 'Tighten the first 5 seconds.';
const devEmail = (name: string) => `${name}@dev.troupe.localhost`;

describe('ReviewService', () => {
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
  /** Not in the film. */
  let barbara: Actor;
  let film: Project;
  /** Each member's membership, by user id. */
  let memberships: Map<string, string>;
  /** Grace's deliverables in the agreed terms: the trailer, and three clips. */
  let trailerKey: string;
  let clipsKey: string;
  /** Grace's task, at work, that needs review. */
  let trailer: Task;

  beforeEach(async () => {
    clock = new FixedClock('2026-12-09T10:00:00.000Z');
    const logger = new MemoryLogger();
    const ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    memory = createMemoryProjects(identity, { clock, ids, logger });
    [ada, grace, alan, linus, barbara] = [
      await signIn('ada'),
      await signIn('grace'),
      await signIn('alan'),
      await signIn('linus'),
      await signIn('barbara'),
    ];
    ({ project: film } = await memory.projects.create(ada, { title: 'Night Market' }));
    memberships = new Map();
    for (const actor of [grace, alan, linus]) {
      memberships.set(actor.userId, (await addMember(memory, film.id, actor.userId)).id);
    }
    [trailerKey, clipsKey] = await agree();
    trailer = await create(ada, {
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

  /** Ada proposes terms with Grace's trailer and clips; the others accept. Returns their keys. */
  async function agree(): Promise<[string, string]> {
    await memory.terms.propose(ada, film.id, {
      deliverables: [
        { userId: grace.userId, description: 'Cut the trailer' },
        { userId: grace.userId, description: 'Cut three clips', quantity: 3 },
      ],
      split: [
        { userId: ada.userId, bps: 4_000 },
        { userId: grace.userId, bps: 3_000 },
        { userId: alan.userId, bps: 2_000 },
        { userId: linus.userId, bps: 1_000 },
      ],
    });
    for (const actor of [grace, alan, linus]) await memory.terms.accept(actor, film.id, 1);
    const agreement = await memory.agreementRepository.current(film.id);
    return [agreement!.deliverables[0]!.key, agreement!.deliverables[1]!.key];
  }

  /** Ada makes them owners too. */
  async function owners(...actors: Actor[]): Promise<void> {
    for (const actor of actors) {
      await memory.members.changeRole(ada, film.id, memberships.get(actor.userId)!, 'owner');
    }
  }

  /** Ada changes the review policy. */
  async function policy(requiredOwnerApprovals: number, allowSoleOwnerSelfApproval = true) {
    const current = await memory.submissions.reviewPolicy(ada, film.id);
    await memory.submissions.setReviewPolicy(
      ada,
      film.id,
      { requiredOwnerApprovals, allowSoleOwnerSelfApproval },
      current.version,
    );
  }

  function create(actor: Actor, input: NewTaskInput): Promise<Task> {
    return memory.tasks.create(actor, film.id, input);
  }

  function submit(actor = grace, task = trailer, links = [CUT]): Promise<SubmissionView> {
    return memory.submissions.submit(actor, film.id, task.id, { links });
  }

  function revise({ submission }: SubmissionView): Promise<SubmissionView> {
    return memory.submissions.revise(grace, film.id, submission.id, { links: [SHORTER_CUT] });
  }

  function review(actor: Actor, submissionId: string, input: ReviewInput): Promise<ReviewOutcome> {
    return memory.reviews.review(actor, film.id, submissionId, input);
  }

  function approve(actor: Actor, submissionId: string, revision = 1) {
    return review(actor, submissionId, { revision, decision: 'approve' });
  }

  function askForChanges(actor: Actor, submissionId: string, revision = 1) {
    return review(actor, submissionId, { revision, decision: 'request_changes', comment: CHANGES });
  }

  async function status(submissionId: string) {
    return (await memory.submissionRepository.get(film.id, submissionId))?.status;
  }

  function taskNow(task: Task): Promise<Task> {
    return memory.tasks.get(ada, film.id, task.id);
  }

  async function column(status: TaskStatus): Promise<string[]> {
    const page = await memory.tasks.list(ada, film.id, { status, limit: 100 });
    return page.items.map(({ id }) => id);
  }

  const ids = (users: readonly { readonly id: string }[] | undefined) => users?.map(({ id }) => id);

  function events(type: string) {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()]
      .filter((event) => event.type === type)
      .map(({ type: eventType, actorId, via, audience, payload }) => ({
        type: eventType,
        actorId,
        via,
        audience,
        payload,
      }));
  }

  async function rejection(promise: Promise<unknown>): Promise<unknown> {
    try {
      await promise;
    } catch (error) {
      return error;
    }
    throw new Error('expected a refusal');
  }

  const members = { kind: 'members' };

  /** What every review event says about the trailer's work. */
  const about = (submissionId: string, revision = 1) => ({
    submissionId,
    taskId: trailer.id,
    title: 'Cut the trailer',
    revision,
    submittedBy: grace.userId,
  });

  describe('review', () => {
    it('approves the work on the second distinct approval of two, exactly once, and its task is done', async () => {
      await owners(alan, linus);
      await policy(2);
      const { submission } = await submit();

      const first = await approve(ada, submission.id);

      expect(first.review.review).toEqual({
        id: first.review.review.id,
        submissionId: submission.id,
        revision: 1,
        reviewerId: ada.userId,
        decision: 'approve',
        comment: null,
        selfApproval: false,
        createdAt: clock.now(),
      });
      expect(first.review.reviewer?.id).toBe(ada.userId);
      expect(first.submission.submission).toEqual(submission);
      expect(first.approval).toMatchObject({ revision: 1, required: 2, selfApproval: false });
      expect(ids(first.approval?.approvedBy)).toEqual([ada.userId]);
      expect(ids(first.approval?.waitingOn)).toEqual([alan.userId, linus.userId]);
      expect(await rejection(approve(ada, submission.id))).toMatchObject({
        kind: 'conflict',
        code: 'already_approved',
      });

      clock.advance({ minutes: 1 });
      const second = await approve(alan, submission.id);

      expect(second.submission.submission).toEqual({
        ...submission,
        status: 'approved',
        updatedAt: clock.now(),
        version: 2,
      });
      expect(second.submission.task).toMatchObject({ status: 'done', doneAt: clock.now() });
      expect(second.approval).toBeNull();
      expect(await column('done')).toEqual([trailer.id]);
      expect(await rejection(approve(linus, submission.id))).toMatchObject({
        kind: 'invalid_state',
        code: 'submission_closed',
      });
      expect(events('submission.approval_added')).toEqual([
        {
          type: 'submission.approval_added',
          actorId: ada.userId,
          via: 'web',
          audience: members,
          payload: {
            ...about(submission.id),
            reviewId: first.review.review.id,
            approvals: 1,
            required: 2,
          },
        },
      ]);
      expect(events('submission.approved')).toEqual([
        {
          type: 'submission.approved',
          actorId: alan.userId,
          via: 'web',
          audience: members,
          payload: {
            ...about(submission.id),
            deliverableKey: trailerKey,
            approvedBy: [ada.userId, alan.userId],
            selfApproval: false,
            reviewId: second.review.review.id,
            // The checks held nothing (#35).
            overrode: [],
          },
        },
      ]);
      // Troupe moves the task, on the reviewer's behalf: no person moves a task out of review.
      expect(events('task.moved').at(-1)).toEqual({
        type: 'task.moved',
        actorId: alan.userId,
        via: 'system',
        audience: members,
        payload: { taskId: trailer.id, title: 'Cut the trailer', from: 'in_review', to: 'done' },
      });
    });

    it('starts the approvals again with each new revision, and refuses a stale one', async () => {
      await owners(alan);
      await policy(2);
      const view = await submit();
      await approve(ada, view.submission.id);

      await revise(view);

      expect(await rejection(approve(alan, view.submission.id, 1))).toMatchObject({
        kind: 'conflict',
        code: 'stale_revision',
        details: { currentRevision: 2 },
      });
      const again = await approve(ada, view.submission.id, 2);
      expect(again.submission.submission.status).toBe('open');
      expect(ids(again.approval?.approvedBy)).toEqual([ada.userId]);
      expect(ids(again.approval?.waitingOn)).toEqual([alan.userId]);
      const approved = await approve(alan, view.submission.id, 2);
      expect(approved.submission.submission.status).toBe('approved');
      expect(events('submission.approved')[0]?.payload).toMatchObject({
        revision: 2,
        approvedBy: [ada.userId, alan.userId],
      });
    });

    it('sends the work back when an owner asks for changes, until a new revision answers them', async () => {
      const view = await submit();
      const other = await create(ada, { title: 'Write the captions', status: 'in_progress' });
      clock.advance({ minutes: 1 });

      const sent = await askForChanges(ada, view.submission.id);

      expect(sent.review.review).toMatchObject({ decision: 'request_changes', comment: CHANGES });
      expect(sent.submission.submission).toMatchObject({
        status: 'changes_requested',
        updatedAt: clock.now(),
        version: 2,
      });
      expect(sent.submission.task.status).toBe('in_progress');
      expect(sent.approval).toBeNull();
      expect(await column('in_progress')).toEqual([trailer.id, other.id]);
      expect(await rejection(approve(ada, view.submission.id))).toMatchObject({
        kind: 'invalid_state',
        code: 'changes_requested',
      });
      expect(events('submission.changes_requested')).toEqual([
        {
          type: 'submission.changes_requested',
          actorId: ada.userId,
          via: 'web',
          audience: members,
          payload: { ...about(view.submission.id), reviewId: sent.review.review.id },
        },
      ]);
      expect(events('task.moved').at(-1)).toMatchObject({
        actorId: ada.userId,
        via: 'system',
        payload: { from: 'in_review', to: 'in_progress' },
      });

      await revise(view);
      expect((await taskNow(trailer)).status).toBe('in_review');
      expect((await approve(ada, view.submission.id, 2)).submission.submission.status).toBe(
        'approved',
      );
    });

    it('needs a comment saying what to change, and changes nothing without one', async () => {
      const view = await submit();

      expect(
        await rejection(
          review(ada, view.submission.id, { revision: 1, decision: 'request_changes' }),
        ),
      ).toMatchObject({
        kind: 'validation',
        code: 'review_invalid',
        fieldErrors: [{ path: 'comment', code: 'comment_required' }],
      });
      expect(await status(view.submission.id)).toBe('open');
      expect(await memory.submissionRepository.reviews(view.submission.id)).toEqual([]);
    });

    it("lets the project's only owner approve their own work when the policy allows it, flagged", async () => {
      const poster = await create(ada, {
        title: 'Design the poster',
        assigneeId: ada.userId,
        requiresReview: true,
      });
      const view = await submit(ada, poster);

      expect(await rejection(askForChanges(ada, view.submission.id))).toMatchObject({
        kind: 'forbidden',
        code: 'own_submission',
      });
      const own = await approve(ada, view.submission.id);

      expect(own.review.review.selfApproval).toBe(true);
      expect(own.submission.submission.status).toBe('approved');
      expect(
        events('submission.approved').map(({ actorId, payload }) => ({
          actorId,
          approvedBy: payload.approvedBy,
          selfApproval: payload.selfApproval,
        })),
      ).toEqual([{ actorId: ada.userId, approvedBy: [ada.userId], selfApproval: true }]);
      // The team sees it was her own, in the feed.
      await memory.relayActivity();
      const feed = await memory.activity.list(grace, film.id, { type: 'submission.approved' });
      expect(feed.items.map(({ activity: { object, data } }) => ({ object, data }))).toEqual([
        {
          object: { kind: 'submission', id: view.submission.id },
          data: expect.objectContaining({ selfApproval: true }) as unknown,
        },
      ]);
    });

    it('lets nobody approve it while the policy keeps the only owner from approving their own', async () => {
      await policy(1, false);
      const poster = await create(ada, {
        title: 'Design the poster',
        assigneeId: ada.userId,
        requiresReview: true,
      });
      const view = await submit(ada, poster);

      expect(await rejection(approve(ada, view.submission.id))).toMatchObject({
        kind: 'forbidden',
        code: 'self_approval_off',
      });
      const { approval } = await memory.reviews.reviews(ada, film.id, view.submission.id);
      expect(approval).toEqual({
        revision: 1,
        required: 1,
        selfApproval: false,
        approvedBy: [],
        waitingOn: [],
      });

      // Once someone else is an owner, they do.
      await owners(alan);
      expect((await approve(alan, view.submission.id)).submission.submission.status).toBe(
        'approved',
      );
    });

    it("leaves an owner's own work to the other owners", async () => {
      await owners(alan);
      const stills = await create(ada, {
        title: 'Shoot the stills',
        assigneeId: alan.userId,
        requiresReview: true,
      });
      const view = await submit(alan, stills);

      expect(await rejection(approve(alan, view.submission.id))).toMatchObject({
        kind: 'forbidden',
        code: 'own_submission',
      });
      expect((await approve(ada, view.submission.id)).submission.submission.status).toBe(
        'approved',
      );
    });

    it('takes reviews from owners alone, by hand in the web app', async () => {
      const view = await submit();
      const notAllowed = {
        kind: 'forbidden',
        code: 'not_allowed',
        details: { action: 'submission.review' },
      };

      expect(await rejection(approve(grace, view.submission.id))).toMatchObject(notAllowed);
      expect(await rejection(approve(alan, view.submission.id))).toMatchObject(notAllowed);
      expect(await rejection(approve(agent(ada), view.submission.id))).toMatchObject({
        kind: 'forbidden',
        code: 'agent_not_allowed',
      });
      expect(await rejection(askForChanges(agent(ada), view.submission.id))).toMatchObject({
        kind: 'forbidden',
        code: 'agent_not_allowed',
      });
      expect(await rejection(approve(barbara, view.submission.id))).toMatchObject({
        kind: 'not_found',
        code: 'project_not_found',
      });
      expect(await rejection(approve(ada, 'not-an-id'))).toMatchObject({
        kind: 'not_found',
        code: 'submission_not_found',
      });
      expect(await memory.submissionRepository.reviews(view.submission.id)).toEqual([]);
    });
  });

  describe('when the owners or the policy change', () => {
    it('approves work whose approvals meet the rule once an owner steps down', async () => {
      await owners(alan, linus);
      await policy(3);
      const view = await submit();
      await approve(ada, view.submission.id);
      await approve(alan, view.submission.id);
      expect(await status(view.submission.id)).toBe('open');
      clock.advance({ minutes: 1 });

      await memory.members.changeRole(ada, film.id, memberships.get(linus.userId)!, 'member');

      expect(await status(view.submission.id)).toBe('approved');
      expect(await taskNow(trailer)).toMatchObject({ status: 'done', doneAt: clock.now() });
      expect(events('submission.approved')).toEqual([
        {
          type: 'submission.approved',
          actorId: ada.userId,
          via: 'system',
          audience: members,
          payload: {
            ...about(view.submission.id),
            deliverableKey: trailerKey,
            approvedBy: [ada.userId, alan.userId],
            selfApproval: false,
            reviewId: null,
            overrode: [],
          },
        },
      ]);
    });

    it('and once an owner leaves', async () => {
      await owners(alan, linus);
      await policy(3);
      const view = await submit();
      await approve(ada, view.submission.id);
      await approve(alan, view.submission.id);

      await memory.members.leave(linus, film.id);

      expect(await status(view.submission.id)).toBe('approved');
      expect(events('submission.approved')[0]).toMatchObject({
        actorId: linus.userId,
        via: 'system',
      });
    });

    it('and once the owners ask for fewer approvals', async () => {
      await owners(alan);
      await policy(2);
      const view = await submit();
      await approve(ada, view.submission.id);
      const untouched = await submit(grace, await taskFor('Cut the teaser'));

      await policy(1);

      expect(await status(view.submission.id)).toBe('approved');
      expect(await status(untouched.submission.id)).toBe('open');
      expect(events('submission.approved')).toHaveLength(1);
      expect(events('submission.approved')[0]).toMatchObject({
        actorId: ada.userId,
        via: 'system',
        payload: { approvedBy: [ada.userId] },
      });
    });

    it("no longer counts the approval of someone who isn't an owner now", async () => {
      await owners(alan, linus);
      await policy(2);
      const view = await submit();
      await approve(linus, view.submission.id);

      await memory.members.changeRole(ada, film.id, memberships.get(linus.userId)!, 'member');

      expect(await status(view.submission.id)).toBe('open');
      const { approval } = await memory.reviews.reviews(ada, film.id, view.submission.id);
      expect(ids(approval?.approvedBy)).toEqual([]);
      expect(ids(approval?.waitingOn)).toEqual([ada.userId, alan.userId]);
      await approve(ada, view.submission.id);
      expect(await status(view.submission.id)).toBe('open');
      await approve(alan, view.submission.id);
      expect(await status(view.submission.id)).toBe('approved');
    });
  });

  describe('reads', () => {
    it("lists a submission's reviews, the latest first, with where its approval stands", async () => {
      await owners(alan);
      await policy(2);
      const view = await submit();
      const asked = await askForChanges(alan, view.submission.id);
      await revise(view);
      clock.advance({ minutes: 1 });
      const approved = await approve(ada, view.submission.id, 2);

      const listed = await memory.reviews.reviews(grace, film.id, view.submission.id);

      expect(listed.reviews.map(({ review: given }) => given)).toEqual([
        approved.review.review,
        asked.review.review,
      ]);
      expect(listed.reviews.map(({ reviewer }) => reviewer?.id)).toEqual([ada.userId, alan.userId]);
      expect(listed.approval).toMatchObject({ revision: 2, required: 2, selfApproval: false });
      expect(ids(listed.approval?.approvedBy)).toEqual([ada.userId]);
      expect(ids(listed.approval?.waitingOn)).toEqual([alan.userId]);

      await approve(alan, view.submission.id, 2);
      expect(
        (await memory.reviews.reviews(grace, film.id, view.submission.id)).approval,
      ).toBeNull();
      expect(
        await rejection(memory.reviews.reviews(barbara, film.id, view.submission.id)),
      ).toMatchObject({ code: 'project_not_found' });
      expect(await rejection(memory.reviews.reviews(grace, film.id, 'not-an-id'))).toMatchObject({
        code: 'submission_not_found',
      });
    });

    it("shows each member's agreed parts, and the approved work that counts towards them", async () => {
      const progress = async () => {
        const view = await memory.reviews.deliverables(grace, film.id);
        return view.members.map(({ userId, member, complete, deliverables }) => ({
          userId,
          name: member?.displayName,
          complete,
          deliverables: deliverables.map(
            ({ deliverable, delivered, complete: done, approved }) => ({
              key: deliverable.key,
              quantity: deliverable.quantity,
              delivered,
              complete: done,
              approved: approved.map(({ submission, revision, task, submitter }) => ({
                submissionId: submission.id,
                revision: revision.number,
                task: task.id,
                submitter: submitter?.id,
              })),
            }),
          ),
        }));
      };
      const agreement = await memory.agreementRepository.current(film.id);
      expect((await memory.reviews.deliverables(grace, film.id)).agreement).toEqual({
        id: agreement!.id,
        version: 1,
      });
      expect(await progress()).toEqual([
        {
          userId: grace.userId,
          name: 'grace',
          complete: false,
          deliverables: [
            { key: trailerKey, quantity: 1, delivered: 0, complete: false, approved: [] },
            { key: clipsKey, quantity: 3, delivered: 0, complete: false, approved: [] },
          ],
        },
      ]);

      // The trailer, approved; two clips at once, approved; and a third clip Alan finished in
      // Grace's place, under review still.
      const forTrailer = await submit();
      await approve(ada, forTrailer.submission.id);
      const clips = await taskFor('Cut the clips', clipsKey);
      const twoClips = await submit(grace, clips, [`${CUT}-1`, `${CUT}-2`]);
      await approve(ada, twoClips.submission.id);
      const lastClip = await taskFor('Cut the last clip', clipsKey, alan);
      const third = await submit(alan, lastClip, [`${CUT}-3`]);

      expect(await progress()).toEqual([
        {
          userId: grace.userId,
          name: 'grace',
          complete: false,
          deliverables: [
            {
              key: trailerKey,
              quantity: 1,
              delivered: 1,
              complete: true,
              approved: [
                {
                  submissionId: forTrailer.submission.id,
                  revision: 1,
                  task: trailer.id,
                  submitter: grace.userId,
                },
              ],
            },
            {
              key: clipsKey,
              quantity: 3,
              delivered: 2,
              complete: false,
              approved: [
                {
                  submissionId: twoClips.submission.id,
                  revision: 1,
                  task: clips.id,
                  submitter: grace.userId,
                },
              ],
            },
          ],
        },
      ]);

      clock.advance({ minutes: 1 });
      await approve(ada, third.submission.id);

      const [mine] = await progress();
      expect(mine?.complete).toBe(true);
      expect(mine?.deliverables[1]).toMatchObject({ delivered: 3, complete: true });
      expect(mine?.deliverables[1]?.approved.map(({ submitter }) => submitter)).toEqual([
        grace.userId,
        alan.userId,
      ]);
      expect(await rejection(memory.reviews.deliverables(barbara, film.id))).toMatchObject({
        code: 'project_not_found',
      });
    });

    it('shows nothing before the team agrees terms', async () => {
      const { project } = await memory.projects.create(ada, { title: 'Next season' });

      expect(await memory.reviews.deliverables(ada, project.id)).toEqual({
        agreement: null,
        members: [],
      });
    });
  });

  describe('notifications', () => {
    it('tells the submitter when owners ask for changes and when they approve the work', async () => {
      const view = await submit();
      await memory.relayEvents();
      await memory.mail.email.clearMailbox();
      await askForChanges(ada, view.submission.id);
      await revise(view);
      await approve(ada, view.submission.id, 2);

      await memory.relayEvents();

      const { items } = await memory.notifications.list(grace, { limit: 100 });
      expect(
        items
          .filter(({ notification }) =>
            ['submission_approved', 'changes_requested'].includes(notification.type),
          )
          .map(({ notification: { type, data }, actor }) => ({
            type,
            data,
            actor: actor?.id,
          })),
      ).toEqual([
        {
          type: 'submission_approved',
          data: {
            submissionId: view.submission.id,
            taskId: trailer.id,
            title: 'Cut the trailer',
            revision: 2,
          },
          actor: ada.userId,
        },
        {
          type: 'changes_requested',
          data: {
            submissionId: view.submission.id,
            taskId: trailer.id,
            title: 'Cut the trailer',
            revision: 1,
          },
          actor: ada.userId,
        },
      ]);
      const mails = (await memory.mail.email.mailbox())
        .toReversed()
        .map(({ template, to, subject }) => ({ template, to, subject }));
      expect(mails).toEqual([
        {
          template: 'changes-requested',
          to: devEmail('grace'),
          subject: 'ada asked for changes to your work for Night Market',
        },
        {
          template: 'submission-approved',
          to: devEmail('grace'),
          subject: 'Your work for Night Market was approved',
        },
      ]);
      // Owners hear nothing of their own reviews.
      expect(
        (await memory.notifications.list(ada, { limit: 100 })).items.map(
          ({ notification }) => notification.type,
        ),
      ).not.toContain('submission_approved');
    });

    it('tells nobody of an approval of their own work', async () => {
      const poster = await create(ada, {
        title: 'Design the poster',
        assigneeId: ada.userId,
        requiresReview: true,
      });
      const view = await submit(ada, poster);
      await approve(ada, view.submission.id);

      await memory.relayEvents();

      const { items } = await memory.notifications.list(ada, { limit: 100 });
      expect(items.map(({ notification }) => notification.type)).not.toContain(
        'submission_approved',
      );
    });
  });

  /** A task at work that needs review, for one of Grace's deliverables or none. */
  function taskFor(title: string, deliverableKey: string | null = null, assignee = grace) {
    return create(ada, {
      title,
      assigneeId: assignee.userId,
      deliverableKey,
      requiresReview: true,
      status: 'in_progress',
    });
  }
});
