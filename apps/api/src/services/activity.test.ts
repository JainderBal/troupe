import { beforeEach, describe, expect, it } from 'vitest';
import type { Activity } from '../domain/activity.js';
import { NotFound, Validation } from '../domain/errors.js';
import type { DomainEvent } from '../domain/events.js';
import { encodeCursor } from '../domain/pagination.js';
import type { Project } from '../domain/projects.js';
import type { Actor } from '../domain/users.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import type { ActivityInput } from './activity.js';
import { EventRecorder, type NewEvent } from './events.js';

describe('ActivityService', () => {
  let clock: FixedClock;
  let ids: SequentialIds;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  let recorder: EventRecorder;
  /** Owns the project. */
  let ada: Actor;
  /** Joins it through an invitation. */
  let grace: Actor;
  /** Not in it. */
  let linus: Actor;
  let project: Project;

  beforeEach(async () => {
    clock = new FixedClock('2026-02-01T10:00:00.000Z');
    const logger = new MemoryLogger();
    ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    memory = createMemoryProjects(identity, { clock, ids, logger });
    recorder = new EventRecorder({ outbox: identity.outbox, ids, clock });
    [ada, grace, linus] = [await signIn('ada'), await signIn('grace'), await signIn('linus')];
    ({ project } = await memory.projects.create(ada, { title: 'Spring launch' }));
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  /** A minute later each time, so each step has a time of its own. */
  function tick(): void {
    clock.advance({ minutes: 1 });
  }

  /** Grace is invited by handle and accepts. */
  async function graceJoins(): Promise<void> {
    tick();
    const user = await identity.users.get(grace.userId);
    await identity.profiles.updateProfile(grace, user!.version, { handle: 'grace' });
    const view = await memory.invitations.create(ada, project.id, { handle: 'grace' });
    tick();
    await memory.invitations.accept(grace, view.invitation.id);
  }

  /** Ada proposes an even split, Grace accepts it, and Ada starts the work. */
  async function agreeAndActivate(): Promise<void> {
    tick();
    await memory.terms.propose(ada, project.id, {
      deliverables: [{ userId: grace.userId, description: 'Edit the launch film' }],
      split: [
        { userId: ada.userId, bps: 5_000 },
        { userId: grace.userId, bps: 5_000 },
      ],
    });
    tick();
    await memory.terms.accept(grace, project.id, 1);
    tick();
    await memory.lifecycle.activate(ada, project.id);
  }

  async function record(...events: NewEvent[]): Promise<DomainEvent[]> {
    return identity.unitOfWork.run(() => recorder.record(...events));
  }

  async function feed(actor: Actor, input: ActivityInput = {}): Promise<Activity[]> {
    const page = await memory.activity.list(actor, project.id, { limit: 100, ...input });
    return page.items.map(({ activity }) => activity);
  }

  const types = (activities: readonly Activity[]) => activities.map(({ type }) => type);

  it('records the events of a project in order, each shown to the people it was for', async () => {
    await graceJoins();
    await memory.relayActivity();
    // The feed is the work's (#94): Grace reads it once the terms that name her are agreed.
    await expect(feed(grace)).rejects.toMatchObject({
      code: 'not_allowed',
      details: { action: 'workspace.read' },
    });
    await agreeAndActivate();
    await memory.relayActivity();

    const everything = [
      'project.activated',
      'member.joined',
      'agreement.created',
      'terms.accepted',
      'terms.member_accepted',
      'terms.proposed',
      'member.joining',
      'invitation.accepted',
      'invitation.sent',
      'project.created',
    ];
    expect(types(await feed(ada))).toEqual(everything);
    // Invitations are the owners' business until one is accepted.
    expect(types(await feed(grace))).toEqual(
      everything.filter((type) => type !== 'invitation.sent'),
    );

    const [activated] = await feed(ada);
    expect(activated).toMatchObject({
      projectId: project.id,
      actorId: ada.userId,
      via: 'web',
      object: { kind: 'project', id: project.id },
      data: { agreementVersion: 1 },
      audience: { kind: 'everyone' },
    });
  });

  it('names who did each thing', async () => {
    await graceJoins();
    await memory.relayActivity();

    const page = await memory.activity.list(ada, project.id);
    const [joining] = page.items;
    expect(joining?.activity.type).toBe('member.joining');
    expect(joining?.actor).toMatchObject({ id: grace.userId, handle: 'grace' });
    expect(page.items.at(-1)?.actor).toMatchObject({ id: ada.userId });
  });

  it('shows a private entry only to the people it names', async () => {
    await graceJoins();
    await agreeAndActivate();
    await record({
      type: 'lane.message_posted',
      projectId: project.id,
      actor: grace,
      audience: { kind: 'users', userIds: [grace.userId] },
    });
    await memory.relayActivity();

    expect(types(await feed(grace))).toContain('lane.message_posted');
    expect(types(await feed(ada))).not.toContain('lane.message_posted');
  });

  it("shows how each thing was done: in the app, by a member's Claude Code, or by Troupe", async () => {
    await graceJoins();
    tick();
    await record({
      type: 'task.created',
      projectId: project.id,
      actor: { userId: grace.userId, via: 'claude_code' },
      audience: { kind: 'members' },
    });
    // An invitation nobody answers expires, by Troupe's hand.
    tick();
    await memory.invitations.create(ada, project.id, { email: 'newcomer@example.com' });
    clock.advance({ days: 30 });
    expect(await memory.invitations.expireDue()).toBe(1);
    await memory.relayActivity();

    const entries = await feed(ada);
    const via = (type: string) => entries.find((entry) => entry.type === type)?.via;
    expect(via('task.created')).toBe('claude_code');
    expect(via('invitation.expired')).toBe('system');
    expect(via('member.joining')).toBe('web');
  });

  it('records each event once, however often it is delivered', async () => {
    const [event] = await record({
      type: 'project.renamed',
      projectId: project.id,
      actor: ada,
      audience: { kind: 'members' },
    });

    const outcomes = await identity.unitOfWork.run(async () => [
      await memory.activity.record(event!),
      await memory.activity.record(event!),
    ]);

    expect(outcomes).toEqual(['recorded', 'duplicate']);
    expect(types(await feed(ada))).toEqual(['project.renamed']);
  });

  it('has nowhere to put an event outside any project, or of a project deleted since', async () => {
    const [deletedAccount] = await record({
      type: 'user.deleted',
      projectId: null,
      actor: { userId: linus.userId, via: 'system' },
      audience: { kind: 'users', userIds: [linus.userId] },
    });
    await memory.projects.delete(ada, project.id);
    const pending = await identity.unitOfWork.run(() =>
      identity.outbox.sequencePending(100, clock.now()),
    );
    const deletedProject = pending.find(({ type }) => type === 'project.deleted');

    expect(await identity.unitOfWork.run(() => memory.activity.record(deletedAccount!))).toBe(
      'skipped',
    );
    expect(await identity.unitOfWork.run(() => memory.activity.record(deletedProject!))).toBe(
      'skipped',
    );
    expect(identity.store.table('activities').size).toBe(0);
  });

  it('pages through the feed, newest first, from where the last page ended', async () => {
    await graceJoins();
    await agreeAndActivate();
    await memory.relayActivity();
    const everything = await feed(ada);

    const seen: Activity[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = await memory.activity.list(ada, project.id, { limit: 4, cursor });
      seen.push(...page.items.map(({ activity }) => activity));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor !== null);

    expect(pages).toBe(3);
    expect(seen).toEqual(everything);
  });

  it('narrows the feed to a type, a subject or a person', async () => {
    await graceJoins();
    await agreeAndActivate();
    await memory.relayActivity();

    expect(types(await feed(ada, { type: 'terms' }))).toEqual([
      'terms.accepted',
      'terms.member_accepted',
      'terms.proposed',
    ]);
    expect(types(await feed(ada, { type: 'member.joined' }))).toEqual(['member.joined']);
    // Grace's acceptance was the last one, so the agreement it made is hers too, and so is
    // her becoming a member by it.
    expect(types(await feed(ada, { actorId: grace.userId }))).toEqual([
      'member.joined',
      'agreement.created',
      'terms.accepted',
      'terms.member_accepted',
      'member.joining',
      'invitation.accepted',
    ]);
    expect(types(await feed(ada, { type: 'terms', actorId: grace.userId }))).toEqual([
      'terms.accepted',
      'terms.member_accepted',
    ]);
  });

  it('refuses a filter or a cursor it cannot use', async () => {
    const refused = (input: ActivityInput) => memory.activity.list(ada, project.id, input);

    await expect(refused({ type: 'terms.%' })).rejects.toMatchObject({
      code: 'invalid_filter',
      fieldErrors: [{ path: 'type' }],
    });
    await expect(refused({ actorId: 'ada' })).rejects.toMatchObject({
      code: 'invalid_filter',
      fieldErrors: [{ path: 'actorId' }],
    });
    for (const cursor of [
      'nonsense',
      encodeCursor([1]),
      encodeCursor(['2026-02-01T10:00:00.000Z']),
      encodeCursor(['2026-02-01T10:00:00.000Z', 'not-an-id']),
      encodeCursor(['yesterday', '00000000-0000-7000-8000-000000000001']),
      encodeCursor(['2026-02-01T10:00:00Z', '00000000-0000-7000-8000-000000000001']),
      encodeCursor([7, '00000000-0000-7000-8000-000000000001']),
    ]) {
      await expect(refused({ cursor })).rejects.toThrow(Validation);
    }
  });

  it('is for members, and their Claude Code, only', async () => {
    await addMember(memory, project.id, grace.userId);
    await memory.relayActivity();

    await expect(memory.activity.list(linus, project.id)).rejects.toThrow(NotFound);
    const agent: Actor = { userId: grace.userId, via: 'claude_code' };
    expect(types(await feed(agent))).toEqual(['project.created']);
  });

  it('lists an entry whose account is gone with no one to name', async () => {
    await record({
      type: 'project.renamed',
      projectId: project.id,
      actor: { userId: '00000000-0000-7000-8000-0000000fffff', via: 'web' },
      audience: { kind: 'members' },
    });
    await memory.relayActivity();

    const page = await memory.activity.list(ada, project.id);
    expect(page.items[0]).toMatchObject({ activity: { type: 'project.renamed' }, actor: null });
  });
});
