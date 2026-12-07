import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Channel, Message } from '../domain/chat.js';
import { projectStream } from '../domain/events.js';
import type { Project } from '../domain/projects.js';
import type { StreamTicket } from '../domain/realtime.js';
import type { Actor } from '../domain/users.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import {
  MAX_STREAMS_PER_USER,
  RealtimeService,
  type RealtimeServiceDeps,
  type StreamMessage,
  type StreamTarget,
} from './realtime.js';

describe('RealtimeService', () => {
  let clock: FixedClock;
  let logger: MemoryLogger;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  /** Owns the project. */
  let ada: Actor;
  /** A member. */
  let grace: Actor;
  /** Not in it. */
  let linus: Actor;
  let project: Project;
  let general: Channel;
  let target: StreamTarget;
  const stops: (() => Promise<void>)[] = [];

  beforeEach(async () => {
    clock = new FixedClock('2026-02-01T10:00:00.000Z');
    logger = new MemoryLogger();
    const ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    memory = createMemoryProjects(identity, { clock, ids, logger });
    [ada, grace, linus] = [await signIn('ada'), await signIn('grace'), await signIn('linus')];
    ({ project } = await memory.projects.create(ada, { title: 'Spring launch' }));
    await addMember(memory, project.id, grace.userId);
    general = (await memory.chat.channels(ada, project.id))[0]!.channel;
    target = { kind: 'project', projectId: project.id };
    await memory.relayActivity();
  });

  afterEach(async () => {
    for (const stop of stops.splice(0)) await stop();
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  /** A service of its own, with other timings, over the same data and hub. */
  function realtimeWith(options: Pick<RealtimeServiceDeps, 'heartbeatMs' | 'maxAgeMs'>) {
    return new RealtimeService({
      tickets: memory.streamTickets,
      outbox: memory.outbox,
      memberships: memory.membershipRepository,
      authz: memory.authz,
      hub: memory.hub,
      clock,
      logger,
      ...options,
    });
  }

  /** Opens a stream for the actor with a fresh ticket, and reads it one message at a time. */
  async function follow(
    actor: Actor,
    to: StreamTarget = target,
    options: { lastEventId?: string; realtime?: RealtimeService } = {},
  ) {
    const realtime = options.realtime ?? memory.realtime;
    const { ticket } = await realtime.issueTicket(actor);
    const stream = await realtime.open(ticket, to, options.lastEventId);
    const controller = new AbortController();
    const messages = stream.messages(controller.signal);
    const stop = async () => {
      controller.abort();
      await messages.return(undefined);
    };
    stops.push(stop);
    const next = async (): Promise<StreamMessage> => {
      const result = await messages.next();
      if (result.done === true) throw new Error('the stream ended');
      return result.value;
    };
    return { stream, messages, next, stop, controller };
  }

  async function post(actor: Actor, channel: Channel, body = 'Cut is up'): Promise<Message> {
    clock.advance({ minutes: 1 });
    return (await memory.chat.post(actor, project.id, channel.id, { body })).message;
  }

  const head = () => memory.outbox.streamHead(projectStream(project.id));
  const laneOf = async (actor: Actor) =>
    (await memory.chat.channels(actor, project.id))[1]!.channel;
  const posted = (message: Message) => ({
    kind: 'event',
    event: expect.objectContaining({
      type: 'message.posted',
      payload: expect.objectContaining({ messageId: message.id }) as object,
    }) as object,
  });
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  describe('issueTicket', () => {
    it('gives a ticket that opens one stream, once, for 30 seconds, and keeps only its hash', async () => {
      const issued = await memory.realtime.issueTicket(grace);
      expect(issued.expiresAt).toEqual(new Date('2026-02-01T10:00:30.000Z'));
      const [kept] = [...identity.store.table<{ ticket: StreamTicket }>('stream_tickets').values()];
      expect(kept?.ticket).toMatchObject({ userId: grace.userId, expiresAt: issued.expiresAt });
      expect(JSON.stringify(kept)).not.toContain(issued.ticket);

      const opened = await memory.realtime.open(issued.ticket, target);
      expect(opened).toMatchObject({ userId: grace.userId, stream: `project:${project.id}` });
      const invalid = { code: 'ticket_invalid', kind: 'unauthenticated' };
      await expect(memory.realtime.open(issued.ticket, target)).rejects.toMatchObject(invalid);
      await expect(memory.realtime.open('made-up', target)).rejects.toMatchObject(invalid);

      const late = await memory.realtime.issueTicket(grace);
      clock.advance({ seconds: 31 });
      await expect(memory.realtime.open(late.ticket, target)).rejects.toMatchObject(invalid);
    });

    it('is for the web app: Claude Code does not follow streams', async () => {
      await expect(
        memory.realtime.issueTicket({ ...grace, via: 'claude_code' }),
      ).rejects.toMatchObject({ code: 'agent_not_allowed' });
    });
  });

  describe('open', () => {
    it('refuses a project the user is not in, using up the ticket', async () => {
      const { ticket } = await memory.realtime.issueTicket(linus);
      await expect(memory.realtime.open(ticket, target)).rejects.toMatchObject({
        code: 'project_not_found',
      });
      await expect(
        memory.realtime.open(ticket, { kind: 'project', projectId: 'not-a-uuid' }),
      ).rejects.toMatchObject({ code: 'ticket_invalid' });
    });

    it('checks the resume point before using the ticket', async () => {
      const { ticket } = await memory.realtime.issueTicket(grace);
      await expect(memory.realtime.open(ticket, target, '-1')).rejects.toMatchObject({
        code: 'invalid_last_event_id',
      });
      await expect(memory.realtime.open(ticket, target, '')).resolves.toMatchObject({
        start: { position: await head(), reset: false },
      });
    });

    it('starts from now, or resumes after the last event the client saw', async () => {
      const first = await post(grace, general);
      const second = await post(grace, general);
      await memory.relayActivity();
      const now = await head();

      const fresh = await follow(ada);
      expect(await fresh.next()).toEqual({
        kind: 'ready',
        stream: `project:${project.id}`,
        position: now,
        reset: false,
        heartbeatMs: 25_000,
      });

      const resumed = await follow(ada, target, { lastEventId: String(now - 2) });
      expect(await resumed.next()).toMatchObject({ kind: 'ready', position: now - 2 });
      expect(await resumed.next()).toMatchObject({ ...posted(first), sequence: now - 1 });
      expect(await resumed.next()).toMatchObject({ ...posted(second), sequence: now });

      // Both then follow what comes next, once each.
      const third = await post(grace, general);
      await memory.relayActivity();
      expect(await fresh.next()).toMatchObject({ ...posted(third), sequence: now + 1 });
      expect(await resumed.next()).toMatchObject({ ...posted(third), sequence: now + 1 });
    });

    it('resets a client that cannot catch up: ahead of the stream, or behind deleted events', async () => {
      await post(grace, general);
      await post(grace, general);
      await memory.relayActivity();
      const now = await head();
      const ahead = await follow(grace, target, { lastEventId: String(now + 5) });
      expect(ahead.stream.start).toEqual({ position: now, reset: true });
      expect(await ahead.next()).toMatchObject({ kind: 'ready', position: now, reset: true });

      clock.advance({ days: 31 });
      await memory.outbox.purgeRelayed(clock.now());
      const behind = await follow(grace, target, { lastEventId: '1' });
      expect(behind.stream.start).toEqual({ position: now, reset: true });
      const caughtUp = await follow(grace, target, { lastEventId: String(now) });
      expect(caughtUp.stream.start).toEqual({ position: now, reset: false });
    });
  });

  describe('messages', () => {
    it('hands on events as the relay numbers them, each once and in order', async () => {
      const ada1 = await follow(ada);
      await ada1.next();
      const coming = ada1.next();
      const first = await post(grace, general);
      const second = await post(ada, general);
      await memory.relayActivity();

      const start = await head();
      expect(await coming).toMatchObject({ ...posted(first), sequence: start - 1 });
      expect(await ada1.next()).toMatchObject({ ...posted(second), sequence: start });
      const event = ((await coming) as Extract<StreamMessage, { kind: 'event' }>).event;
      expect(event).toMatchObject({ projectId: project.id, actorId: grace.userId, via: 'web' });
    });

    it('shows each viewer only what they may see: a lane to its owner, owners their own', async () => {
      const [ada1, grace1] = [await follow(ada), await follow(grace)];
      await ada1.next();
      await grace1.next();
      const note = await post(grace, await laneOf(grace), 'Note to self');
      await memory.invitations.create(ada, project.id, { email: 'alan@example.com' });
      const said = await post(grace, general);
      await memory.relayActivity();
      const now = await head();

      expect(await ada1.next()).toMatchObject({
        kind: 'event',
        event: { type: 'invitation.sent' },
        sequence: now - 1,
      });
      expect(await ada1.next()).toMatchObject({ ...posted(said), sequence: now });
      expect(await grace1.next()).toMatchObject({ ...posted(note), sequence: now - 2 });
      expect(await grace1.next()).toMatchObject({ ...posted(said), sequence: now });
    });

    it("follows a person's own events on their stream", async () => {
      const mine = await follow(grace, { kind: 'user' });
      expect(await mine.next()).toMatchObject({
        kind: 'ready',
        stream: `user:${grace.userId}`,
        position: 0,
      });
      await post(grace, general);
      const note = await post(grace, await laneOf(grace), 'Note to self');
      await memory.relayActivity();

      expect(await mine.next()).toMatchObject({ ...posted(note), sequence: 1 });
    });

    it("closes a removed member's project stream after telling them", async () => {
      const [ada1, grace1] = [await follow(ada), await follow(grace)];
      await ada1.next();
      await grace1.next();
      const membership = await memory.membershipRepository.get(project.id, grace.userId);
      await memory.members.remove(ada, project.id, membership!.id);
      await post(ada, general, 'After Grace left');
      await memory.relayActivity();

      const left = { kind: 'event', event: { type: 'member.left' } };
      expect(await grace1.next()).toMatchObject(left);
      expect(await grace1.next()).toMatchObject({ kind: 'closed', reason: 'access_ended' });
      expect((await grace1.messages.next()).done).toBe(true);
      expect(await ada1.next()).toMatchObject(left);
      expect(await ada1.next()).toMatchObject({ kind: 'event', event: { type: 'message.posted' } });
      expect(memory.realtime.openStreams).toBe(1);
    });

    it('checks access again at each heartbeat, closing a stream whose viewer is gone', async () => {
      const realtime = realtimeWith({ heartbeatMs: 20 });
      const grace1 = await follow(grace, target, { realtime });
      await grace1.next();
      expect(await grace1.next()).toEqual({ kind: 'heartbeat', position: await head() });

      // Ended without an event on the stream, as a repair by hand would.
      const membership = await memory.membershipRepository.get(project.id, grace.userId);
      await memory.membershipRepository.update({ ...membership!, leftAt: clock.now() });
      expect(await grace1.next()).toMatchObject({ kind: 'closed', reason: 'access_ended' });
    });

    it('catches up at the heartbeat on events whose hint was lost', async () => {
      const realtime = realtimeWith({ heartbeatMs: 50 });
      const ada1 = await follow(ada, target, { realtime });
      await ada1.next();
      const coming = ada1.next();
      await pause(10);
      const lost = await post(grace, general);
      await identity.unitOfWork.run(() => memory.outbox.sequencePending(100, clock.now()));

      expect(await coming).toMatchObject(posted(lost));
      expect(await ada1.next()).toEqual({ kind: 'heartbeat', position: await head() });
    });

    it('says where it is at each heartbeat, past events the viewer may not see', async () => {
      const realtime = realtimeWith({ heartbeatMs: 20 });
      const ada1 = await follow(ada, target, { realtime });
      await ada1.next();
      await post(grace, await laneOf(grace), 'Note to self');
      await memory.relayActivity();

      expect(await ada1.next()).toEqual({ kind: 'heartbeat', position: await head() });
    });

    it('ends as expired after its age, for the client to prove its session again', async () => {
      const realtime = realtimeWith({ maxAgeMs: 30 });
      const ada1 = await follow(ada, target, { realtime });
      await ada1.next();
      expect(await ada1.next()).toEqual({
        kind: 'closed',
        position: await head(),
        reason: 'expired',
      });
      expect((await ada1.messages.next()).done).toBe(true);
      expect(realtime.openStreams).toBe(0);
    });

    it('ends every stream at shutdown, and ends one opened after it at once', async () => {
      const [ada1, mine] = [await follow(ada), await follow(grace, { kind: 'user' })];
      await ada1.next();
      await mine.next();
      const coming = ada1.next();

      memory.realtime.endAll();
      expect(await coming).toMatchObject({ kind: 'closed', reason: 'shutdown' });
      expect(await mine.next()).toMatchObject({ kind: 'closed', reason: 'shutdown' });
      const late = await follow(ada);
      expect(await late.next()).toMatchObject({ kind: 'ready' });
      expect(await late.next()).toMatchObject({ kind: 'closed', reason: 'shutdown' });
      for (const stream of [ada1, mine, late]) {
        expect((await stream.messages.next()).done).toBe(true);
      }
      expect(memory.realtime.openStreams).toBe(0);
    });

    it('stops when the client goes away', async () => {
      const ada1 = await follow(ada);
      await ada1.next();
      const coming = ada1.messages.next();
      expect(memory.realtime.openStreams).toBe(1);

      ada1.controller.abort();
      expect(await coming).toEqual({ done: true, value: undefined });
      expect(memory.realtime.openStreams).toBe(0);
    });

    it(`lets one person hold ${MAX_STREAMS_PER_USER} streams open on an instance`, async () => {
      const open = [];
      for (let index = 0; index < MAX_STREAMS_PER_USER; index += 1) {
        const stream = await follow(ada, index % 2 === 0 ? target : { kind: 'user' });
        await stream.next();
        open.push(stream);
      }
      await expect(follow(ada)).rejects.toMatchObject({ code: 'too_many_streams' });
      const graces = await follow(grace);
      expect(await graces.next()).toMatchObject({ kind: 'ready' });

      await open[0]!.stop();
      const another = await follow(ada);
      expect(await another.next()).toMatchObject({ kind: 'ready' });
    });
  });
});
