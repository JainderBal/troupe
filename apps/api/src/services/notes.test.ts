import { beforeEach, describe, expect, it } from 'vitest';
import { MAX_NOTE_LENGTH } from '../domain/notes.js';
import type { Project } from '../domain/projects.js';
import type { Task } from '../domain/tasks.js';
import type { Actor } from '../domain/users.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';

describe('NoteService', () => {
  let clock: FixedClock;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  /** Owns both projects. */
  let ada: Actor;
  /** In the spring project. */
  let grace: Actor;
  /** In neither. */
  let linus: Actor;
  let spring: Project;
  let summer: Project;
  let trailer: Task;

  beforeEach(async () => {
    clock = new FixedClock('2026-02-01T10:00:00.000Z');
    const logger = new MemoryLogger();
    const ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    memory = createMemoryProjects(identity, { clock, ids, logger });
    [ada, grace, linus] = [await signIn('ada'), await signIn('grace'), await signIn('linus')];
    ({ project: spring } = await memory.projects.create(ada, { title: 'Spring launch' }));
    ({ project: summer } = await memory.projects.create(ada, { title: 'Summer tour' }));
    await addMember(memory, spring.id, grace.userId);
    trailer = await memory.tasks.create(ada, spring.id, { title: 'Cut the trailer' });
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  function agent(actor: Actor): Actor {
    return { ...actor, via: 'claude_code' };
  }

  function events(type: string) {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()]
      .filter((event) => event.type === type)
      .map(({ actorId, via, payload }) => ({ actorId, via, payload }));
  }

  it('keeps a note on a task as its author wrote it, by hand or through Claude Code', async () => {
    const byAgent = await memory.notes.add(agent(grace), spring.id, trailer.id, {
      body: '  Exported at **4K**.\r\nLUT: `grades/spring.cube`  ',
    });
    expect(byAgent).toEqual({
      note: {
        id: expect.any(String) as string,
        projectId: spring.id,
        taskId: trailer.id,
        authorId: grace.userId,
        body: 'Exported at **4K**.\nLUT: `grades/spring.cube`',
        via: 'claude_code',
        createdAt: clock.now(),
      },
      author: expect.objectContaining({ id: grace.userId, displayName: 'grace' }) as unknown,
    });
    clock.advance({ minutes: 1 });
    const byHand = await memory.notes.add(ada, spring.id, trailer.id, { body: 'Looks right.' });
    expect(byHand.note.via).toBe('web');

    expect(events('note.added')).toEqual([
      {
        actorId: grace.userId,
        via: 'claude_code',
        payload: { noteId: byAgent.note.id, taskId: trailer.id, title: 'Cut the trailer' },
      },
      {
        actorId: ada.userId,
        via: 'web',
        payload: { noteId: byHand.note.id, taskId: trailer.id, title: 'Cut the trailer' },
      },
    ]);
    // The feed shows it as about the task.
    await memory.relayActivity();
    const feed = await memory.activity.list(ada, spring.id, { type: 'note' });
    expect(feed.items.map(({ activity }) => [activity.via, activity.object])).toEqual([
      ['web', { kind: 'task', id: trailer.id }],
      ['claude_code', { kind: 'task', id: trailer.id }],
    ]);
  });

  it("lists a task's notes for every member, newest first, in pages", async () => {
    const bodies = ['First', 'Second', 'Third'];
    for (const [n, body] of bodies.entries()) {
      await memory.notes.add(n === 1 ? ada : agent(grace), spring.id, trailer.id, { body });
      clock.advance({ minutes: 1 });
    }
    const teaser = await memory.tasks.create(ada, spring.id, { title: 'Cut the teaser' });
    await memory.notes.add(ada, spring.id, teaser.id, { body: 'Elsewhere' });

    const page = await memory.notes.list(agent(ada), spring.id, trailer.id, { limit: 2 });
    expect(page.items.map(({ note, author }) => [note.body, author?.id])).toEqual([
      ['Third', grace.userId],
      ['Second', ada.userId],
    ]);
    const next = await memory.notes.list(grace, spring.id, trailer.id, {
      limit: 2,
      cursor: page.nextCursor,
    });
    expect(next.items.map(({ note }) => note.body)).toEqual(['First']);
    expect(next.nextCursor).toBeNull();
    expect((await memory.notes.list(ada, spring.id, teaser.id)).items).toHaveLength(1);
  });

  it('refuses a blank or long note', async () => {
    for (const [body, code] of [
      [' \n ', 'body_empty'],
      ['x'.repeat(MAX_NOTE_LENGTH + 1), 'body_too_long'],
    ] as const) {
      await expect(memory.notes.add(grace, spring.id, trailer.id, { body })).rejects.toMatchObject({
        code: 'note_invalid',
        fieldErrors: [{ path: 'body', code }],
      });
    }
    expect(events('note.added')).toEqual([]);
  });

  it("needs the project's own task, and a member, and a project that is not done", async () => {
    for (const taskId of ['T-1', '00000000-0000-7000-8000-0000000000ff']) {
      await expect(
        memory.notes.add(grace, spring.id, taskId, { body: 'Hi' }),
      ).rejects.toMatchObject({ code: 'task_not_found' });
    }
    await expect(memory.notes.list(ada, summer.id, trailer.id)).rejects.toMatchObject({
      code: 'task_not_found',
    });
    for (const call of [
      () => memory.notes.add(linus, spring.id, trailer.id, { body: 'Hi' }),
      () => memory.notes.list(linus, spring.id, trailer.id),
      () =>
        memory.notes.add({ ...agent(grace), projectId: summer.id }, spring.id, trailer.id, {
          body: 'Hi',
        }),
    ]) {
      await expect(call()).rejects.toMatchObject({ code: 'project_not_found' });
    }

    await memory.notes.add(grace, spring.id, trailer.id, { body: 'Before the end' });
    await memory.terms.propose(ada, spring.id, {
      deliverables: [],
      split: [
        { userId: ada.userId, bps: 5_000 },
        { userId: grace.userId, bps: 5_000 },
      ],
    });
    await memory.terms.accept(grace, spring.id, 1);
    await memory.lifecycle.activate(ada, spring.id);
    await memory.lifecycle.complete(ada, spring.id);
    await expect(
      memory.notes.add(grace, spring.id, trailer.id, { body: 'After' }),
    ).rejects.toMatchObject({ code: 'project_done' });
    expect((await memory.notes.list(grace, spring.id, trailer.id)).items).toHaveLength(1);
  });

  it('go with their task', async () => {
    await memory.notes.add(grace, spring.id, trailer.id, { body: 'Exported' });
    await memory.tasks.delete(ada, spring.id, trailer.id);
    await expect(memory.notes.list(ada, spring.id, trailer.id)).rejects.toMatchObject({
      code: 'task_not_found',
    });
    expect(
      await memory.noteRepository.list(spring.id, trailer.id, { before: null, limit: 10 }),
    ).toEqual([]);
  });
});
