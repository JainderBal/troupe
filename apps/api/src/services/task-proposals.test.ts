import { beforeEach, describe, expect, it } from 'vitest';
import type { ChannelKind } from '../domain/chat.js';
import type { Project } from '../domain/projects.js';
import { MAX_PROPOSALS_AT_ONCE, type TaskProposal } from '../domain/task-proposals.js';
import type { Actor } from '../domain/users.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import type { ProposalInput } from '../domain/task-proposals.js';

describe('TaskProposalService', () => {
  let clock: FixedClock;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  /** Owns both projects. */
  let ada: Actor;
  /** In both. */
  let grace: Actor;
  /** In the spring one only. */
  let alan: Actor;
  /** In neither. */
  let linus: Actor;
  let spring: Project;
  let summer: Project;

  beforeEach(async () => {
    clock = new FixedClock('2026-02-01T10:00:00.000Z');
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
    ({ project: spring } = await memory.projects.create(ada, { title: 'Spring launch' }));
    ({ project: summer } = await memory.projects.create(ada, { title: 'Summer tour' }));
    await addMember(memory, spring.id, grace.userId);
    await addMember(memory, spring.id, alan.userId);
    await addMember(memory, summer.id, grace.userId);
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  /** The person's own Claude Code; limited to one project when given one. */
  function agent(actor: Actor, projectId?: string): Actor {
    return projectId === undefined
      ? { ...actor, via: 'claude_code' }
      : { ...actor, via: 'claude_code', projectId };
  }

  /** The id of the project's channel, or of the actor's own lane, in a project. */
  async function channel(actor: Actor, kind: ChannelKind, projectId = spring.id) {
    const listed = await memory.chat.channels(actor, projectId);
    return listed.find(({ channel: { kind: found } }) => found === kind)!.channel.id;
  }

  async function say(actor: Actor, channelId: string, body: string, projectId = spring.id) {
    return (await memory.chat.post(actor, projectId, channelId, { body })).message.id;
  }

  /** Grace's Claude Code proposes the tasks in the spring project. */
  async function propose(...inputs: ProposalInput[]): Promise<TaskProposal[]> {
    const views = await memory.taskProposals.propose(agent(grace), spring.id, inputs);
    return views.map(({ proposal }) => proposal);
  }

  async function stored(proposal: TaskProposal): Promise<TaskProposal | null> {
    return memory.taskProposalRepository.get(proposal.projectId, proposal.id);
  }

  function events(type: string) {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()]
      .filter((event) => event.type === type)
      .map(({ actorId, via, payload }) => ({ actorId, via, payload }));
  }

  /** Agrees terms in the spring project, activates it and completes it. */
  async function finishSpring(): Promise<void> {
    await memory.terms.propose(ada, spring.id, {
      deliverables: [],
      split: [
        { userId: ada.userId, bps: 5_000 },
        { userId: grace.userId, bps: 5_000 },
        { userId: alan.userId, bps: 0 },
      ],
    });
    await memory.terms.accept(grace, spring.id, 1);
    await memory.terms.accept(alan, spring.id, 1);
    await memory.lifecycle.activate(ada, spring.id);
    await memory.lifecycle.complete(ada, spring.id);
  }

  describe('propose', () => {
    it('keeps what was proposed, pending, with the open tasks each may repeat', async () => {
      const said = await say(ada, await channel(ada, 'project'), 'A trailer, and a bus.');
      const open = await memory.tasks.create(ada, spring.id, { title: 'Cut the Trailer' });
      await memory.tasks.create(ada, spring.id, { title: 'Book the bus', status: 'done' });

      const views = await memory.taskProposals.propose(agent(grace), spring.id, [
        {
          title: ' Cut the trailer ',
          suggestedAssigneeId: alan.userId,
          dueDate: '2026-03-01',
          sourceMessageIds: [said],
        },
        { title: 'Book the bus', kind: 'ops', description: 'Fifty seats.' },
      ]);

      expect(views.map(({ proposal }) => proposal)).toEqual([
        {
          id: expect.any(String) as string,
          projectId: spring.id,
          title: 'Cut the trailer',
          description: null,
          kind: 'work',
          suggestedAssigneeId: alan.userId,
          dueDate: '2026-03-01',
          sourceMessageIds: [said],
          status: 'pending',
          proposedBy: grace.userId,
          via: 'claude_code',
          createdAt: clock.now(),
          decidedBy: null,
          decidedAt: null,
          taskId: null,
          rejectReason: null,
          version: 1,
        },
        expect.objectContaining({
          title: 'Book the bus',
          kind: 'ops',
          description: 'Fifty seats.',
        }),
      ]);
      // Open tasks of the same title, case aside: a done one is not the same work any more.
      expect(views.map(({ duplicates }) => duplicates.map(({ id }) => id))).toEqual([
        [open.id],
        [],
      ]);
      for (const { proposal } of views) expect(await stored(proposal)).toEqual(proposal);
      expect(events('task_proposal.created')).toEqual(
        views.map(({ proposal }) => ({
          actorId: grace.userId,
          via: 'claude_code',
          payload: { taskProposalId: proposal.id, title: proposal.title },
        })),
      );
    });

    it('names messages every member reads: the project channel and task threads', async () => {
      const task = await memory.tasks.create(ada, spring.id, { title: 'Cut the trailer' });
      const [thread] = await memory.chat.channels(ada, spring.id, { taskId: task.id });
      const inThread = await say(ada, thread!.channel.id, 'Ninety seconds, then.');
      const inChannel = await say(alan, await channel(alan, 'project'), 'And a teaser?');

      const [proposal] = await propose({
        title: 'Cut a teaser',
        sourceMessageIds: [inChannel, inThread],
      });
      expect(proposal!.sourceMessageIds).toEqual([inChannel, inThread]);
    });

    it('refuses the lot over any problem, reporting each at once', async () => {
      const own = await say(grace, await channel(grace, 'lane'), 'Note to self');
      const adas = await say(ada, await channel(ada, 'lane'), 'Private');
      const elsewhere = await say(
        grace,
        await channel(grace, 'project', summer.id),
        'Elsewhere',
        summer.id,
      );
      const fine = await say(grace, await channel(grace, 'project'), 'Fine');

      await expect(
        propose({ title: 'Fine' }, { title: ' ' }, { title: 'Late', dueDate: '2026-02-30' }),
      ).rejects.toMatchObject({
        code: 'task_proposal_invalid',
        fieldErrors: [
          { path: 'proposals.1.title', code: 'title_empty' },
          { path: 'proposals.2.dueDate', code: 'date_invalid' },
        ],
      });
      // A lane is private, the proposer's own too, so its messages are as unknown as missing
      // ones, or another project's.
      let error: unknown;
      try {
        await propose(
          { title: 'Fine', sourceMessageIds: [fine] },
          { title: 'Who', suggestedAssigneeId: linus.userId },
          { title: 'Where', sourceMessageIds: [fine, own, adas, elsewhere] },
        );
      } catch (caught) {
        error = caught;
      }
      expect(error).toMatchObject({
        code: 'task_proposal_invalid',
        fieldErrors: [
          { path: 'proposals.1.suggestedAssigneeId', code: 'not_a_member' },
          { path: 'proposals.2.sourceMessageIds', code: 'message_unknown' },
        ],
      });
      const { fieldErrors } = error as { fieldErrors: { message: string }[] };
      expect(fieldErrors[1]!.message).toBe(
        "Name messages in the project's channel or a task's thread: " +
          `${own}, ${adas}, ${elsewhere} are not.`,
      );
      expect((await memory.taskProposals.list(ada, spring.id)).items).toEqual([]);
      expect(events('task_proposal.created')).toEqual([]);
    });

    it('suggests nobody still joining for the work (#94)', async () => {
      await addMember(memory, spring.id, linus.userId, 'joining');
      await expect(
        propose({ title: 'Who', suggestedAssigneeId: linus.userId }),
      ).rejects.toMatchObject({
        code: 'task_proposal_invalid',
        fieldErrors: [{ path: 'proposals.0.suggestedAssigneeId', code: 'not_a_member' }],
      });
    });

    it(`takes from 1 to ${String(MAX_PROPOSALS_AT_ONCE)} at once`, async () => {
      for (const count of [0, MAX_PROPOSALS_AT_ONCE + 1]) {
        await expect(
          propose(...Array.from({ length: count }, (_, n) => ({ title: `Task ${String(n)}` }))),
        ).rejects.toMatchObject({
          code: 'task_proposal_invalid',
          fieldErrors: [{ path: 'proposals', code: 'proposal_count' }],
        });
      }
      const titles = Array.from({ length: MAX_PROPOSALS_AT_ONCE }, (_, n) => ({
        title: `Task ${String(n)}`,
      }));
      expect(await propose(...titles)).toHaveLength(MAX_PROPOSALS_AT_ONCE);
    });

    it('is for members, by hand or through Claude Code, while the project is not done', async () => {
      // People may propose too, though they would rather add the task.
      const [byHand] = (
        await memory.taskProposals.propose(alan, spring.id, [{ title: 'Edit' }])
      ).map(({ proposal }) => proposal);
      expect(byHand).toMatchObject({ proposedBy: alan.userId, via: 'web' });

      await expect(
        memory.taskProposals.propose(linus, spring.id, [{ title: 'Edit' }]),
      ).rejects.toMatchObject({ code: 'project_not_found' });
      await expect(
        memory.taskProposals.propose(agent(grace, summer.id), spring.id, [{ title: 'Edit' }]),
      ).rejects.toMatchObject({ code: 'project_not_found' });

      await finishSpring();
      await expect(propose({ title: 'Edit' })).rejects.toMatchObject({ code: 'project_done' });
    });
  });

  describe('accept', () => {
    it("puts the task on the board by the board's rules, edited, and says so in the chat", async () => {
      const [trailer, bus] = await propose(
        {
          title: 'Cut the trailer',
          description: 'Ninety seconds.',
          suggestedAssigneeId: alan.userId,
          dueDate: '2026-03-01',
        },
        { title: 'Book the bus' },
      );
      clock.advance({ minutes: 5 });

      const { proposal, task } = await memory.taskProposals.accept(ada, spring.id, trailer!.id, {
        title: 'Cut the teaser',
        priority: 'high',
      });

      expect(task).toMatchObject({
        number: 1,
        title: 'Cut the teaser',
        description: 'Ninety seconds.',
        kind: 'work',
        assigneeId: alan.userId,
        dueDate: '2026-03-01',
        priority: 'high',
        status: 'todo',
        createdBy: ada.userId,
      });
      expect(await memory.taskRepository.get(spring.id, task.id)).toEqual(task);
      expect(proposal).toEqual({
        ...trailer,
        status: 'accepted',
        decidedBy: ada.userId,
        decidedAt: clock.now(),
        taskId: task.id,
        version: 2,
      });
      expect(await stored(trailer!)).toEqual(proposal);
      expect(await stored(bus!)).toEqual(bus);

      const notices = await memory.chat.messages(alan, spring.id, await channel(alan, 'project'));
      expect(notices.items).toEqual([
        {
          message: expect.objectContaining({
            authorId: null,
            via: 'system',
            body: 'T-1 "Cut the teaser" is on the board, from a proposal.',
            mentions: [],
          }) as unknown,
          author: null,
          attachments: [],
        },
      ]);
      expect(events('task.created')).toMatchObject([{ actorId: ada.userId, via: 'web' }]);
      expect(events('task_proposal.accepted')).toEqual([
        {
          actorId: ada.userId,
          via: 'web',
          payload: {
            taskProposalId: trailer!.id,
            taskId: task.id,
            title: 'Cut the teaser',
            proposedBy: grace.userId,
          },
        },
      ]);
      // Troupe posted it, for Ada.
      expect(events('message.posted')).toMatchObject([{ actorId: ada.userId, via: 'system' }]);
    });

    it("takes the proposal's fields as they are when nothing is edited", async () => {
      const [bus] = await propose({ title: 'Book the bus', kind: 'ops', dueDate: '2026-03-02' });

      const { task } = await memory.taskProposals.accept(alan, spring.id, bus!.id);
      expect(task).toMatchObject({
        title: 'Book the bus',
        kind: 'ops',
        assigneeId: null,
        dueDate: '2026-03-02',
        priority: 'normal',
        createdBy: alan.userId,
      });
    });

    it('leaves the proposal pending when the board refuses its task', async () => {
      const [trailer] = await propose({
        title: 'Cut the trailer',
        suggestedAssigneeId: alan.userId,
      });
      await memory.members.leave(alan, spring.id);

      await expect(memory.taskProposals.accept(ada, spring.id, trailer!.id)).rejects.toMatchObject({
        code: 'task_invalid',
        fieldErrors: [{ path: 'assigneeId', code: 'not_a_member' }],
      });
      expect(await stored(trailer!)).toEqual(trailer);
      expect(events('task_proposal.accepted')).toEqual([]);

      // Someone else, or nobody, will do.
      const { task } = await memory.taskProposals.accept(ada, spring.id, trailer!.id, {
        assigneeId: null,
      });
      expect(task.assigneeId).toBeNull();
    });
  });

  describe('reject', () => {
    it('turns a proposal down, with a reason when one is given', async () => {
      const [trailer, bus] = await propose({ title: 'Cut the trailer' }, { title: 'Book the bus' });

      const rejected = await memory.taskProposals.reject(grace, spring.id, trailer!.id, {
        reason: '  We have this one. ',
      });
      expect(rejected).toEqual({
        ...trailer,
        status: 'rejected',
        decidedBy: grace.userId,
        decidedAt: clock.now(),
        rejectReason: 'We have this one.',
        version: 2,
      });
      expect(await stored(trailer!)).toEqual(rejected);
      expect((await memory.taskProposals.reject(alan, spring.id, bus!.id)).rejectReason).toBeNull();
      expect(events('task_proposal.rejected')).toEqual([
        {
          actorId: grace.userId,
          via: 'web',
          payload: {
            taskProposalId: trailer!.id,
            title: 'Cut the trailer',
            proposedBy: grace.userId,
          },
        },
        {
          actorId: alan.userId,
          via: 'web',
          payload: { taskProposalId: bus!.id, title: 'Book the bus', proposedBy: grace.userId },
        },
      ]);
      // Nothing reached the board or the chat.
      expect((await memory.tasks.list(ada, spring.id)).items).toEqual([]);
      expect(events('message.posted')).toEqual([]);
    });

    it('keeps a reason short', async () => {
      const [trailer] = await propose({ title: 'Cut the trailer' });
      await expect(
        memory.taskProposals.reject(ada, spring.id, trailer!.id, { reason: 'x'.repeat(501) }),
      ).rejects.toMatchObject({
        code: 'task_proposal_invalid',
        fieldErrors: [{ path: 'reason', code: 'reason_too_long' }],
      });
      expect(await stored(trailer!)).toEqual(trailer);
    });
  });

  describe('deciding', () => {
    it('happens once', async () => {
      const [trailer, bus] = await propose({ title: 'Cut the trailer' }, { title: 'Book the bus' });
      await memory.taskProposals.accept(ada, spring.id, trailer!.id);
      await memory.taskProposals.reject(ada, spring.id, bus!.id);

      for (const [proposal, status] of [
        [trailer!, 'accepted'],
        [bus!, 'rejected'],
      ] as const) {
        for (const decide of [
          () => memory.taskProposals.accept(grace, spring.id, proposal.id),
          () => memory.taskProposals.reject(grace, spring.id, proposal.id),
        ]) {
          await expect(decide()).rejects.toMatchObject({
            code: 'task_proposal_decided',
            details: { status },
          });
        }
      }
      expect((await memory.tasks.list(ada, spring.id)).items).toHaveLength(1);
    });

    it("is people's: their Claude Code only proposes", async () => {
      const [trailer] = await propose({ title: 'Cut the trailer' });
      for (const decide of [
        () => memory.taskProposals.accept(agent(ada), spring.id, trailer!.id),
        () => memory.taskProposals.reject(agent(grace), spring.id, trailer!.id),
      ]) {
        await expect(decide()).rejects.toMatchObject({ code: 'agent_not_allowed' });
      }
      expect(await stored(trailer!)).toEqual(trailer);
    });

    it("needs the project's own proposal, in a project that is not done", async () => {
      const [trailer] = await propose({ title: 'Cut the trailer' });
      for (const proposalId of ['T-1', '00000000-0000-7000-8000-0000000000ff']) {
        await expect(memory.taskProposals.accept(ada, spring.id, proposalId)).rejects.toMatchObject(
          { code: 'task_proposal_not_found' },
        );
      }
      await expect(memory.taskProposals.reject(ada, summer.id, trailer!.id)).rejects.toMatchObject({
        code: 'task_proposal_not_found',
      });
      await expect(
        memory.taskProposals.accept(linus, spring.id, trailer!.id),
      ).rejects.toMatchObject({ code: 'project_not_found' });

      await finishSpring();
      for (const decide of [
        () => memory.taskProposals.accept(ada, spring.id, trailer!.id),
        () => memory.taskProposals.reject(ada, spring.id, trailer!.id),
      ]) {
        await expect(decide()).rejects.toMatchObject({ code: 'project_done' });
      }
    });
  });

  describe('list', () => {
    it('lists newest first, in one state when asked, in pages', async () => {
      const [first] = await propose({ title: 'Cut the trailer' });
      clock.advance({ minutes: 1 });
      const [second] = await propose({ title: 'Book the bus' });
      clock.advance({ minutes: 1 });
      const [third] = await propose({ title: 'Print the posters' });
      await memory.taskProposals.accept(ada, spring.id, first!.id);
      await memory.taskProposals.reject(ada, spring.id, second!.id);

      const all = await memory.taskProposals.list(agent(alan), spring.id);
      expect(all.items.map(({ proposal }) => [proposal.title, proposal.status])).toEqual([
        ['Print the posters', 'pending'],
        ['Book the bus', 'rejected'],
        ['Cut the trailer', 'accepted'],
      ]);
      // A decided proposal repeats nothing: the task it made is its own.
      expect(all.items.map(({ duplicates }) => duplicates)).toEqual([[], [], []]);

      const pending = await memory.taskProposals.list(ada, spring.id, { status: 'pending' });
      expect(pending.items.map(({ proposal }) => proposal.id)).toEqual([third!.id]);

      const page = await memory.taskProposals.list(ada, spring.id, { limit: 2 });
      expect(page.items.map(({ proposal }) => proposal.id)).toEqual([third!.id, second!.id]);
      const next = await memory.taskProposals.list(ada, spring.id, {
        limit: 2,
        cursor: page.nextCursor,
      });
      expect(next.items.map(({ proposal }) => proposal.id)).toEqual([first!.id]);
      expect(next.nextCursor).toBeNull();
    });

    it('is for members, and still reads a done project', async () => {
      await propose({ title: 'Cut the trailer' });
      await expect(memory.taskProposals.list(linus, spring.id)).rejects.toMatchObject({
        code: 'project_not_found',
      });
      await finishSpring();
      expect((await memory.taskProposals.list(alan, spring.id)).items).toHaveLength(1);
    });
  });
});
