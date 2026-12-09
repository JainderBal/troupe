import { beforeEach, describe, expect, it } from 'vitest';
import type { Project } from '../domain/projects.js';
import type { Actor } from '../domain/users.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';

describe('BriefFactsService', () => {
  let clock: FixedClock;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  let ada: Actor;
  let grace: Actor;
  let alan: Actor;
  let spring: Project;
  let summer: Project;

  beforeEach(async () => {
    clock = new FixedClock('2026-02-09T08:00:00.000Z');
    const logger = new MemoryLogger();
    const ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    memory = createMemoryProjects(identity, { clock, ids, logger });
    [ada, grace, alan] = [await signIn('ada'), await signIn('grace'), await signIn('alan')];
    ({ project: spring } = await memory.projects.create(ada, { title: 'Spring launch' }));
    ({ project: summer } = await memory.projects.create(ada, { title: 'Summer tour' }));
    await addMember(memory, spring.id, grace.userId);
    await addMember(memory, spring.id, alan.userId);
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  it("gathers the project's board, proposals and open terms, with its members' names", async () => {
    const since = clock.now();
    const before = await memory.tasks.create(ada, spring.id, {
      title: 'Write the brief',
      status: 'done',
    });
    clock.advance({ hours: 1 });
    const trailer = await memory.tasks.create(ada, spring.id, {
      title: 'Cut the trailer',
      assigneeId: grace.userId,
    });
    await memory.tasks.move(grace, spring.id, trailer.id, { status: 'done', afterId: null });
    await memory.tasks.create(grace, spring.id, {
      title: 'Book the bus',
      assigneeId: alan.userId,
      status: 'blocked',
      blockedReason: 'Waiting for the quote',
      dueDate: '2026-02-08',
    });
    await memory.tasks.create(ada, spring.id, {
      title: 'Colour grade',
      status: 'in_progress',
      dueDate: '2026-02-10',
    });
    await memory.tasks.create(ada, summer.id, { title: 'Elsewhere', status: 'in_progress' });
    await memory.taskProposals.propose({ ...grace, via: 'claude_code' }, spring.id, [
      { title: 'Order the posters' },
    ]);
    await memory.terms.propose(grace, spring.id, {
      deliverables: [{ userId: grace.userId, description: 'Edit the launch film' }],
      split: [
        { userId: ada.userId, bps: 4_000 },
        { userId: grace.userId, bps: 3_000 },
        { userId: alan.userId, bps: 3_000 },
      ],
    });
    // What anyone writes in their own lane never reaches a brief.
    const lane = (await memory.chat.channels(grace, spring.id)).find(
      ({ channel }) => channel.kind === 'lane',
    )!.channel;
    await memory.chat.post(grace, spring.id, lane.id, { body: 'Thinking of quitting the film' });

    const facts = await memory.briefFacts.gather(spring.id, '2026-02-09', since);

    expect(facts).toEqual({
      day: '2026-02-09',
      since: since.toISOString(),
      done: {
        items: [
          {
            taskId: trailer.id,
            ref: 'T-2',
            title: 'Cut the trailer',
            assignee: { userId: grace.userId, name: 'grace' },
            dueDate: null,
          },
        ],
        total: 1,
      },
      inProgress: {
        items: [expect.objectContaining({ ref: 'T-4', title: 'Colour grade' }) as unknown],
        total: 1,
      },
      blocked: {
        items: [
          expect.objectContaining({
            ref: 'T-3',
            assignee: { userId: alan.userId, name: 'alan' },
            reason: 'Waiting for the quote',
          }) as unknown,
        ],
        total: 1,
      },
      inReview: { items: [], total: 0 },
      overdue: { items: [expect.objectContaining({ ref: 'T-3' }) as unknown], total: 1 },
      dueSoon: { items: [expect.objectContaining({ ref: 'T-4' }) as unknown], total: 1 },
      proposals: {
        items: [
          {
            proposalId: expect.any(String) as string,
            title: 'Order the posters',
            proposedBy: { userId: grace.userId, name: 'grace' },
          },
        ],
        total: 1,
      },
      terms: {
        version: 1,
        waitingOn: [
          { userId: ada.userId, name: 'ada' },
          { userId: alan.userId, name: 'alan' },
        ],
      },
    });
    expect(JSON.stringify(facts)).not.toContain(before.title);
    expect(JSON.stringify(facts)).not.toContain('quitting');
  });

  it('finds nothing in a project with nothing on it', async () => {
    const facts = await memory.briefFacts.gather(summer.id, '2026-02-09', clock.now());
    expect(facts).toMatchObject({
      done: { total: 0 },
      inProgress: { total: 0 },
      proposals: { total: 0 },
      terms: null,
    });
  });
});
