import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Asset } from '../domain/assets.js';
import type { Project } from '../domain/projects.js';
import type { DeliveryInput } from '../domain/submissions.js';
import type { Task, TaskStatus } from '../domain/tasks.js';
import type { Actor } from '../domain/users.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import type { SubmissionsInput, SubmissionView } from './submissions.js';
import type { NewTaskInput } from './tasks.js';

const CUT = 'https://youtu.be/nightmarket';
const SHORTER_CUT = 'https://youtu.be/nightmarket-short';
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** A PNG's first bytes, then zeros up to `size`. */
function png(size = 64): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set(PNG_SIGNATURE);
  return bytes;
}

/** An MP4's first box, then zeros up to `size`. */
function mp4(size = 64): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set([0, 0, 0, 0x18]);
  bytes.set(new TextEncoder().encode('ftypmp42'), 4);
  return bytes;
}

describe('SubmissionService', () => {
  let clock: FixedClock;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  /** Owns the film. */
  let ada: Actor;
  /** On its team: Grace cuts the trailer. */
  let grace: Actor;
  let alan: Actor;
  /** Not in it. */
  let linus: Actor;
  let film: Project;
  /** Grace's deliverable in the agreed terms. */
  let trailerKey: string;
  /** Grace's task, at work, that needs review. */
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
    await addMember(memory, film.id, grace.userId);
    await addMember(memory, film.id, alan.userId);
    trailerKey = await agree();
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

  /** Ada proposes terms with Grace's trailer; the others accept. Returns its key. */
  async function agree(): Promise<string> {
    await memory.terms.propose(ada, film.id, {
      deliverables: [{ userId: grace.userId, description: 'Cut the trailer' }],
      split: [
        { userId: ada.userId, bps: 4_000 },
        { userId: grace.userId, bps: 4_000 },
        { userId: alan.userId, bps: 2_000 },
      ],
    });
    await memory.terms.accept(grace, film.id, 1);
    await memory.terms.accept(alan, film.id, 1);
    const agreement = await memory.agreementRepository.current(film.id);
    return agreement!.deliverables[0]!.key;
  }

  function create(actor: Actor, input: NewTaskInput): Promise<Task> {
    return memory.tasks.create(actor, film.id, input);
  }

  function submit(
    actor: Actor,
    task: Task = trailer,
    input: DeliveryInput = { links: [CUT] },
  ): Promise<SubmissionView> {
    return memory.submissions.submit(actor, film.id, task.id, input);
  }

  function revise(
    actor: Actor,
    submissionId: string,
    input: DeliveryInput = { links: [SHORTER_CUT] },
  ) {
    return memory.submissions.revise(actor, film.id, submissionId, input);
  }

  function withdraw(actor: Actor, submissionId: string) {
    return memory.submissions.withdraw(actor, film.id, submissionId);
  }

  function taskNow(task: Task): Promise<Task> {
    return memory.tasks.get(ada, film.id, task.id);
  }

  async function column(status: TaskStatus): Promise<string[]> {
    const page = await memory.tasks.list(ada, film.id, { status, limit: 100 });
    return page.items.map(({ id }) => id);
  }

  function submissionNow(id: string) {
    return memory.submissionRepository.get(film.id, id);
  }

  /** What a review asking for changes does (#34): the work, and its task, go back to work. */
  async function askForChanges({ submission }: SubmissionView): Promise<void> {
    await memory.submissionRepository.update({
      ...submission,
      status: 'changes_requested',
      version: submission.version + 1,
    });
    const task = await taskNow(trailer);
    await memory.taskRepository.update({
      ...task,
      status: 'in_progress',
      version: task.version + 1,
    });
  }

  /** Requests an upload, sends the file to storage and completes it, a minute after the last. */
  async function uploaded(
    actor: Actor,
    bytes: Uint8Array = png(),
    filename = 'cover.png',
    projectId = film.id,
  ): Promise<Asset> {
    clock.advance({ minutes: 1 });
    const ticket = await memory.assets.requestUpload(actor, projectId, {
      filename,
      size: bytes.length,
    });
    await memory.storage.upload(ticket.upload, bytes);
    return memory.assets.complete(actor, projectId, ticket.asset.id);
  }

  function events(prefix: string) {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()]
      .filter(({ type }) => type.startsWith(prefix))
      .map(({ type, actorId, via, audience, payload }) => ({
        type,
        actorId,
        via,
        audience,
        payload,
      }));
  }

  const notAllowed = (action: string) => ({
    kind: 'forbidden',
    code: 'not_allowed',
    details: { action },
  });

  describe('submit', () => {
    it("hands in the assignee's work, open for review, with the task at the top of in_review", async () => {
      const teaser = await create(ada, {
        title: 'Cut the teaser',
        assigneeId: grace.userId,
        requiresReview: true,
      });
      const first = await submit(grace, teaser);
      clock.advance({ minutes: 5 });

      const view = await submit(grace, trailer, { note: 'The cut, 1:12.', links: [CUT] });

      const now = clock.now();
      expect(view).toEqual({
        submission: {
          id: view.submission.id,
          projectId: film.id,
          taskId: trailer.id,
          deliverableKey: trailerKey,
          submittedBy: grace.userId,
          status: 'open',
          currentRevision: 1,
          withdrawnReason: null,
          createdAt: now,
          updatedAt: now,
          version: 1,
        },
        task: await taskNow(trailer),
        submitter: expect.objectContaining({ id: grace.userId }) as object,
        revisions: [
          {
            revision: {
              submissionId: view.submission.id,
              number: 1,
              note: 'The cut, 1:12.',
              links: [CUT],
              assetIds: [],
              via: 'web',
              submittedAt: now,
            },
            files: [],
          },
        ],
      });
      expect(view.task.status).toBe('in_review');
      expect(await column('in_review')).toEqual([trailer.id, teaser.id]);
      expect(events('submission.')).toEqual([
        {
          type: 'submission.opened',
          actorId: grace.userId,
          via: 'web',
          audience: { kind: 'members' },
          payload: {
            submissionId: first.submission.id,
            taskId: teaser.id,
            title: 'Cut the teaser',
            revision: 1,
            submittedBy: grace.userId,
            deliverableKey: null,
          },
        },
        {
          type: 'submission.opened',
          actorId: grace.userId,
          via: 'web',
          audience: { kind: 'members' },
          payload: {
            submissionId: view.submission.id,
            taskId: trailer.id,
            title: 'Cut the trailer',
            revision: 1,
            submittedBy: grace.userId,
            deliverableKey: trailerKey,
          },
        },
      ]);
      expect(events('task.moved').map(({ payload }) => payload)).toEqual([
        { taskId: teaser.id, title: 'Cut the teaser', from: 'todo', to: 'in_review' },
        { taskId: trailer.id, title: 'Cut the trailer', from: 'in_progress', to: 'in_review' },
      ]);
    });

    it('leaves the task in review to its review: no move in or out by hand (409)', async () => {
      const move = (status: TaskStatus) =>
        memory.tasks.move(ada, film.id, trailer.id, { status, afterId: null });
      await expect(move('in_review')).rejects.toMatchObject({
        kind: 'invalid_state',
        code: 'submission_required',
      });
      await submit(grace);

      for (const status of ['todo', 'in_progress', 'blocked', 'done'] as const) {
        await expect(move(status)).rejects.toMatchObject({
          kind: 'invalid_state',
          code: 'task_in_review',
        });
      }
      expect((await taskNow(trailer)).status).toBe('in_review');
    });

    it('takes one submission under way per task: what follows is a revision (409)', async () => {
      const { submission } = await submit(grace);

      await expect(submit(grace)).rejects.toMatchObject({
        kind: 'conflict',
        code: 'submission_exists',
        details: { submissionId: submission.id },
      });
      expect(events('submission.')).toHaveLength(1);
    });

    it("is for the task's assignee alone, by hand or through their own Claude Code", async () => {
      await expect(submit(ada)).rejects.toMatchObject(notAllowed('submission.create'));
      await expect(submit(alan)).rejects.toMatchObject(notAllowed('submission.create'));
      await expect(submit(agent(alan))).rejects.toMatchObject(notAllowed('submission.create'));
      await expect(submit(linus)).rejects.toMatchObject({ code: 'project_not_found' });
      const unassigned = await create(ada, { title: 'Score the film', requiresReview: true });
      await expect(submit(ada, unassigned)).rejects.toMatchObject(notAllowed('submission.create'));

      const view = await submit(agent(grace));

      expect(view.revisions[0]?.revision.via).toBe('claude_code');
      expect(events('submission.opened')[0]).toMatchObject({
        actorId: grace.userId,
        via: 'claude_code',
      });
    });

    it('is for a task that needs review, in a project still going', async () => {
      const errand = await create(ada, { title: 'Book the venue', assigneeId: grace.userId });
      await expect(submit(grace, errand)).rejects.toMatchObject({
        kind: 'invalid_state',
        code: 'review_not_required',
      });
      await expect(
        memory.submissions.submit(grace, film.id, randomUUID(), { links: [CUT] }),
      ).rejects.toMatchObject({ kind: 'not_found', code: 'task_not_found' });

      await memory.lifecycle.activate(ada, film.id);
      await memory.lifecycle.complete(ada, film.id);

      await expect(submit(grace)).rejects.toMatchObject({ code: 'project_done' });
    });

    it('asks for proof, and reports every rule broken at once (422)', async () => {
      await expect(
        submit(grace, trailer, { note: 'Done!', links: ['http://example.com/cut'] }),
      ).rejects.toMatchObject({
        kind: 'validation',
        code: 'submission_invalid',
        fieldErrors: [{ path: 'links.0', code: 'url_not_https' }],
      });
      await expect(submit(grace, trailer, { note: 'Done!' })).rejects.toMatchObject({
        fieldErrors: [{ path: 'links', code: 'proof_required' }],
      });
      expect((await taskNow(trailer)).status).toBe('in_progress');
    });

    it("hands in the project's complete files, never a video: a video goes as a link", async () => {
      const cover = await uploaded(grace);
      const cut = await uploaded(grace, mp4(), 'cut.mp4');
      const moodboard = await memory.assets.addLink(grace, film.id, {
        url: 'https://www.figma.com/file/abc/',
      });
      const poster = await memory.assets.requestUpload(grace, film.id, {
        filename: 'poster.png',
        size: 64,
      });
      const alansPoster = await memory.assets.requestUpload(alan, film.id, {
        filename: 'poster.png',
        size: 64,
      });
      const { project: other } = await memory.projects.create(grace, { title: 'Other' });
      const elsewhere = await uploaded(grace, png(), 'cover.png', other.id);

      await expect(
        submit(grace, trailer, {
          assetIds: [cut.id, moodboard.id, poster.asset.id, alansPoster.asset.id, elsewhere.id],
        }),
      ).rejects.toMatchObject({
        kind: 'validation',
        code: 'submission_invalid',
        fieldErrors: [
          { path: 'assetIds.0', code: 'video_file' },
          { path: 'assetIds.1', code: 'not_a_file' },
          { path: 'assetIds.2', code: 'file_incomplete' },
          { path: 'assetIds.3', code: 'file_not_found' },
          { path: 'assetIds.4', code: 'file_not_found' },
        ],
      });
      expect(await column('in_review')).toEqual([]);

      const view = await submit(grace, trailer, { links: [CUT], assetIds: [cover.id] });

      expect(view.revisions[0]?.revision).toMatchObject({ links: [CUT], assetIds: [cover.id] });
      expect(view.revisions[0]?.files.map(({ id }) => id)).toEqual([cover.id]);
    });
  });

  describe('revise', () => {
    it('hands in a new revision while in review, the latest first; the task stays put', async () => {
      const first = await submit(grace);
      clock.advance({ hours: 1 });

      const view = await revise(agent(grace), first.submission.id, {
        note: 'Shorter: 0:58.',
        links: [SHORTER_CUT],
      });

      expect(view.submission).toEqual({
        ...first.submission,
        currentRevision: 2,
        updatedAt: clock.now(),
        version: 2,
      });
      expect(
        view.revisions.map(({ revision }) => [revision.number, revision.via, revision.links]),
      ).toEqual([
        [2, 'claude_code', [SHORTER_CUT]],
        [1, 'web', [CUT]],
      ]);
      expect(events('task.moved')).toHaveLength(1);
      expect(events('submission.revised')).toEqual([
        {
          type: 'submission.revised',
          actorId: grace.userId,
          via: 'claude_code',
          audience: { kind: 'members' },
          payload: {
            submissionId: first.submission.id,
            taskId: trailer.id,
            title: 'Cut the trailer',
            revision: 2,
            submittedBy: grace.userId,
            deliverableKey: trailerKey,
          },
        },
      ]);
    });

    it('answers changes asked for: open again, with the task back at the top of in_review', async () => {
      const first = await submit(grace);
      await askForChanges(first);

      const view = await revise(grace, first.submission.id);

      expect(view.submission).toMatchObject({ status: 'open', currentRevision: 2, version: 3 });
      expect(view.task.status).toBe('in_review');
      expect(await column('in_review')).toEqual([trailer.id]);
      expect(events('task.moved').at(-1)?.payload).toEqual({
        taskId: trailer.id,
        title: 'Cut the trailer',
        from: 'in_progress',
        to: 'in_review',
      });
    });

    it("counts for the task's deliverable as it is now", async () => {
      const { submission } = await submit(grace);
      const inReview = await taskNow(trailer);
      await memory.tasks.update(ada, film.id, trailer.id, inReview.version, {
        deliverableKey: null,
      });

      expect((await revise(grace, submission.id)).submission.deliverableKey).toBeNull();
    });

    it('is for its submitter alone, while it is under way', async () => {
      const { submission } = await submit(grace);
      await expect(revise(ada, submission.id)).rejects.toMatchObject(
        notAllowed('submission.create'),
      );
      await expect(revise(alan, submission.id)).rejects.toMatchObject(
        notAllowed('submission.create'),
      );
      await expect(revise(grace, 'not-a-submission')).rejects.toMatchObject({
        kind: 'not_found',
        code: 'submission_not_found',
      });

      await withdraw(grace, submission.id);

      await expect(revise(grace, submission.id)).rejects.toMatchObject({
        kind: 'invalid_state',
        code: 'submission_closed',
      });
    });
  });

  describe('deliver', () => {
    it("opens a submission, then hands in revisions of it, as the assignee's Claude Code does", async () => {
      const deliver = (actor: Actor, links: string[]) =>
        memory.submissions.deliver(actor, film.id, trailer.id, { links });

      const first = await deliver(agent(grace), [CUT]);
      const second = await deliver(agent(grace), [SHORTER_CUT]);

      expect(second.submission).toMatchObject({ id: first.submission.id, currentRevision: 2 });
      expect(events('submission.').map(({ type, via }) => [type, via])).toEqual([
        ['submission.opened', 'claude_code'],
        ['submission.revised', 'claude_code'],
      ]);
      await expect(deliver(agent(alan), [CUT])).rejects.toMatchObject(
        notAllowed('submission.create'),
      );
      const errand = await create(ada, { title: 'Book the venue', assigneeId: grace.userId });
      await expect(
        memory.submissions.deliver(agent(grace), film.id, errand.id, { links: [CUT] }),
      ).rejects.toMatchObject({ code: 'review_not_required' });
    });
  });

  describe('withdraw', () => {
    it('takes the work back, and the task in review back to the top of in_progress', async () => {
      const { submission } = await submit(grace);
      const color = await create(ada, { title: 'Grade the color', status: 'in_progress' });
      clock.advance({ minutes: 5 });

      const view = await withdraw(grace, submission.id);

      expect(view.submission).toEqual({
        ...submission,
        status: 'withdrawn',
        withdrawnReason: 'withdrawn',
        updatedAt: clock.now(),
        version: 2,
      });
      expect(view.task.status).toBe('in_progress');
      expect(await column('in_progress')).toEqual([trailer.id, color.id]);
      expect(events('submission.withdrawn')).toEqual([
        {
          type: 'submission.withdrawn',
          actorId: grace.userId,
          via: 'web',
          audience: { kind: 'members' },
          payload: {
            submissionId: submission.id,
            taskId: trailer.id,
            title: 'Cut the trailer',
            submittedBy: grace.userId,
            reason: 'withdrawn',
          },
        },
      ]);
      expect(events('task.moved').at(-1)?.payload).toEqual({
        taskId: trailer.id,
        title: 'Cut the trailer',
        from: 'in_review',
        to: 'in_progress',
      });

      // Handed in again, it is a submission of its own.
      expect((await submit(grace)).submission.id).not.toBe(submission.id);
    });

    it('is for its submitter or an owner, by hand, while it is under way', async () => {
      const { submission } = await submit(grace);
      await expect(withdraw(alan, submission.id)).rejects.toMatchObject(
        notAllowed('submission.withdraw'),
      );
      for (const actor of [agent(grace), agent(ada)]) {
        await expect(withdraw(actor, submission.id)).rejects.toMatchObject({
          code: 'agent_not_allowed',
        });
      }

      expect((await withdraw(ada, submission.id)).submission.status).toBe('withdrawn');
      expect(events('submission.withdrawn')[0]?.actorId).toBe(ada.userId);
      await expect(withdraw(ada, submission.id)).rejects.toMatchObject({
        kind: 'invalid_state',
        code: 'submission_closed',
      });
    });

    it('leaves a task whose changes were asked for where it is', async () => {
      const first = await submit(grace);
      await askForChanges(first);
      const moves = events('task.moved').length;

      const view = await withdraw(grace, first.submission.id);

      expect(view.task.status).toBe('in_progress');
      expect(events('task.moved')).toHaveLength(moves);
    });
  });

  describe('on the board', () => {
    it('withdraws the work when the task goes to someone else, and puts the task back to work', async () => {
      const { submission } = await submit(grace);
      const inReview = await taskNow(trailer);

      const updated = await memory.tasks.update(ada, film.id, trailer.id, inReview.version, {
        assigneeId: alan.userId,
      });

      expect(updated).toEqual(await taskNow(trailer));
      expect(updated).toMatchObject({ assigneeId: alan.userId, status: 'in_progress' });
      expect(await submissionNow(submission.id)).toMatchObject({
        status: 'withdrawn',
        withdrawnReason: 'reassigned',
      });
      expect(events('submission.withdrawn')).toMatchObject([
        { actorId: ada.userId, payload: { reason: 'reassigned' } },
      ]);
      // The work is Alan's now.
      expect((await submit(alan)).submission.submittedBy).toBe(alan.userId);
    });

    it('withdraws the work when the task needs review no more, done by hand then', async () => {
      const { submission } = await submit(grace);
      const inReview = await taskNow(trailer);

      const updated = await memory.tasks.update(ada, film.id, trailer.id, inReview.version, {
        requiresReview: false,
      });

      expect(updated).toMatchObject({ requiresReview: false, status: 'in_progress' });
      expect(await submissionNow(submission.id)).toMatchObject({
        withdrawnReason: 'review_waived',
      });
      await expect(
        memory.tasks.move(grace, film.id, trailer.id, { status: 'done', afterId: null }),
      ).resolves.toMatchObject({ status: 'done' });
    });

    it('keeps the work under review through other changes', async () => {
      const { submission } = await submit(grace);
      const inReview = await taskNow(trailer);

      await memory.tasks.update(grace, film.id, trailer.id, inReview.version, {
        title: 'Cut the trailer, 1:12',
        priority: 'high',
      });

      expect(await submissionNow(submission.id)).toMatchObject({ status: 'open' });
      expect((await taskNow(trailer)).status).toBe('in_review');
      expect(events('submission.withdrawn')).toEqual([]);
    });

    it('withdraws the work of a member who leaves', async () => {
      const { submission } = await submit(grace);

      await memory.members.leave(grace, film.id);

      expect(await submissionNow(submission.id)).toMatchObject({
        status: 'withdrawn',
        withdrawnReason: 'submitter_left',
      });
      expect(await taskNow(trailer)).toMatchObject({ assigneeId: null, status: 'in_progress' });
      expect(events('submission.withdrawn')[0]?.actorId).toBe(grace.userId);
    });

    it('keeps a task with work handed in, until the work is withdrawn (409)', async () => {
      const { submission } = await submit(grace);
      await expect(memory.tasks.delete(ada, film.id, trailer.id)).rejects.toMatchObject({
        kind: 'invalid_state',
        code: 'task_has_submission',
      });

      await withdraw(grace, submission.id);
      await memory.tasks.delete(ada, film.id, trailer.id);

      expect(await submissionNow(submission.id)).toBeNull();
      expect(await memory.submissionRepository.revisions(submission.id)).toEqual([]);
    });
  });

  describe('reads', () => {
    it('shows every revision, the latest first, with the files the project still holds', async () => {
      const cover = await uploaded(grace);
      const still = await uploaded(grace, png(128), 'still.png');
      const { submission } = await submit(grace, trailer, { assetIds: [still.id, cover.id] });
      await revise(grace, submission.id, { assetIds: [cover.id] });

      await memory.assets.delete(grace, film.id, still.id);

      const view = await memory.submissions.get(alan, film.id, submission.id);
      expect(
        view.revisions.map(({ revision, files }) => [revision.number, files.map(({ id }) => id)]),
      ).toEqual([
        [2, [cover.id]],
        [1, [cover.id]],
      ]);
      // What was handed in stays as it was.
      expect(view.revisions[1]?.revision.assetIds).toEqual([still.id, cover.id]);
    });

    it('lists the newest first, by status, task or submitter, a page at a time', async () => {
      const teaser = await create(ada, {
        title: 'Cut the teaser',
        assigneeId: alan.userId,
        requiresReview: true,
      });
      const first = await submit(grace);
      clock.advance({ minutes: 1 });
      const second = await submit(alan, teaser);
      await withdraw(grace, first.submission.id);
      const ids = async (input: SubmissionsInput) =>
        (await memory.submissions.list(ada, film.id, input)).items.map(
          ({ submission }) => submission.id,
        );

      expect(await ids({})).toEqual([second.submission.id, first.submission.id]);
      expect(await ids({ status: 'open' })).toEqual([second.submission.id]);
      expect(await ids({ status: 'withdrawn' })).toEqual([first.submission.id]);
      expect(await ids({ taskId: trailer.id })).toEqual([first.submission.id]);
      expect(await ids({ submittedBy: alan.userId })).toEqual([second.submission.id]);

      const page = await memory.submissions.list(agent(grace), film.id, { limit: 1 });
      expect(page.items).toEqual([
        {
          submission: second.submission,
          task: await taskNow(teaser),
          submitter: expect.objectContaining({ id: alan.userId }) as object,
        },
      ]);
      const rest = await memory.submissions.list(grace, film.id, {
        limit: 1,
        cursor: page.nextCursor,
      });
      expect(rest.items.map(({ submission }) => submission.id)).toEqual([first.submission.id]);
      expect(rest.nextCursor).toBeNull();
      for (const filter of [{ taskId: 'T-1' }, { submittedBy: 'grace' }]) {
        await expect(memory.submissions.list(ada, film.id, filter)).rejects.toMatchObject({
          kind: 'validation',
          code: 'invalid_filter',
          fieldErrors: [{ path: Object.keys(filter)[0] }],
        });
      }
    });

    it('is for members and their Claude Code, not someone still joining', async () => {
      const { submission } = await submit(grace);
      await addMember(memory, film.id, linus.userId, 'joining');

      const read = await memory.submissions.get(agent(alan), film.id, submission.id);

      expect(read.submission.id).toBe(submission.id);
      const refused = notAllowed('workspace.read');
      await expect(memory.submissions.get(linus, film.id, submission.id)).rejects.toMatchObject(
        refused,
      );
      await expect(memory.submissions.list(linus, film.id)).rejects.toMatchObject(refused);
      await expect(memory.submissions.reviewPolicy(linus, film.id)).rejects.toMatchObject(refused);
      await expect(memory.submissions.get(ada, film.id, randomUUID())).rejects.toMatchObject({
        code: 'submission_not_found',
      });
    });
  });

  describe('review policy', () => {
    it("is Troupe's own until the owners change it, as of its version", async () => {
      expect(await memory.submissions.reviewPolicy(grace, film.id)).toEqual({
        projectId: film.id,
        requiredOwnerApprovals: 1,
        allowSoleOwnerSelfApproval: true,
        updatedBy: null,
        updatedAt: null,
        version: 1,
      });

      const changed = await memory.submissions.setReviewPolicy(
        ada,
        film.id,
        { requiredOwnerApprovals: 1, allowSoleOwnerSelfApproval: false },
        1,
      );

      expect(changed).toEqual({
        projectId: film.id,
        requiredOwnerApprovals: 1,
        allowSoleOwnerSelfApproval: false,
        updatedBy: ada.userId,
        updatedAt: clock.now(),
        version: 2,
      });
      expect(await memory.submissions.reviewPolicy(agent(alan), film.id)).toEqual(changed);
      expect(events('review_policy.')).toEqual([
        {
          type: 'review_policy.updated',
          actorId: ada.userId,
          via: 'web',
          audience: { kind: 'members' },
          payload: { version: 2, fields: ['allowSoleOwnerSelfApproval'] },
        },
      ]);
      await expect(
        memory.submissions.setReviewPolicy(ada, film.id, { allowSoleOwnerSelfApproval: true }, 1),
      ).rejects.toMatchObject({ kind: 'precondition_failed', code: 'stale_version' });
      // The same policy again changes nothing.
      expect(
        await memory.submissions.setReviewPolicy(
          ada,
          film.id,
          { allowSoleOwnerSelfApproval: false },
          2,
        ),
      ).toEqual(changed);
      expect(events('review_policy.')).toHaveLength(1);
    });

    it('asks no more approvals than the project has owners (422)', async () => {
      const ask = (required: number) =>
        memory.submissions.setReviewPolicy(ada, film.id, { requiredOwnerApprovals: required }, 1);
      await expect(ask(2)).rejects.toMatchObject({
        kind: 'validation',
        code: 'review_policy_invalid',
        fieldErrors: [{ path: 'requiredOwnerApprovals', code: 'more_than_owners' }],
      });
      await expect(ask(0)).rejects.toMatchObject({
        fieldErrors: [{ path: 'requiredOwnerApprovals', code: 'approvals_invalid' }],
      });

      await addMember(memory, film.id, linus.userId, 'owner');

      expect((await ask(2)).requiredOwnerApprovals).toBe(2);
    });

    it('is for owners, by hand, in a project still going', async () => {
      const set = (actor: Actor) =>
        memory.submissions.setReviewPolicy(actor, film.id, { requiredOwnerApprovals: 1 }, 1);
      await expect(set(grace)).rejects.toMatchObject(notAllowed('review_policy.update'));
      await expect(set(agent(ada))).rejects.toMatchObject({ code: 'agent_not_allowed' });

      await memory.lifecycle.activate(ada, film.id);
      await memory.lifecycle.complete(ada, film.id);

      await expect(set(ada)).rejects.toMatchObject({ code: 'project_done' });
      // What it was stays for everyone to read.
      expect((await memory.submissions.reviewPolicy(grace, film.id)).version).toBe(1);
    });
  });
});
