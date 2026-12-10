import { beforeEach, describe, expect, it } from 'vitest';
import type { NumberedEvent } from '../domain/events.js';
import type { Project } from '../domain/projects.js';
import type { Actor } from '../domain/users.js';
import { registerJobs } from '../jobs/definition.js';
import { deleteIdentityJob } from '../jobs/privacy.js';
import { FixedClock } from '../testing/fixed-clock.js';
import {
  createMemoryIdentity,
  type MemoryIdentity,
  StubIdentityProvider,
} from '../testing/identity.js';
import { stubJobServices } from '../testing/jobs.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';

describe('AccountService', () => {
  let clock: FixedClock;
  let logger: MemoryLogger;
  let provider: StubIdentityProvider;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  let ada: Actor;
  let grace: Actor;
  let spring: Project;
  let general: string;

  beforeEach(async () => {
    clock = new FixedClock('2027-02-01T10:00:00.000Z');
    logger = new MemoryLogger();
    const ids = new SequentialIds();
    provider = new StubIdentityProvider();
    identity = createMemoryIdentity({ clock, ids, logger, provider });
    memory = createMemoryProjects(identity, { clock, ids, logger });
    ada = await signIn('user_ada', 'Ada');
    grace = await signIn('user_grace', 'Grace');
    ({ project: spring } = await memory.projects.create(ada, { title: 'Spring launch' }));
    await addMember(memory, spring.id, grace.userId);
    const [channel] = await memory.chat.channels(ada, spring.id);
    general = channel!.channel.id;
    await registerJobs(
      memory.privacyJobs,
      [deleteIdentityJob],
      stubJobServices({ account: memory.account }),
    );
  });

  /** Signs someone in through the stub provider, as Clerk would. */
  async function signIn(externalUserId: string, firstName: string): Promise<Actor> {
    provider.signIn(externalUserId, { firstName });
    const result = await identity.identity.authenticate(new Headers());
    if (!result.ok) throw new Error(`could not sign ${firstName} in`);
    return result.actor;
  }

  const post = (actor: Actor, body: string) =>
    memory.chat.post(actor, spring.id, general, { body });

  /** The channel's messages, oldest first: who wrote each, what it says, and if it is gone. */
  async function channel() {
    const { items } = await memory.chat.messages(ada, spring.id, general);
    return items
      .map(({ message, author }) => ({
        by: author?.displayName ?? null,
        body: message.body,
        deleted: message.deletedAt !== null,
      }))
      .reverse();
  }

  const happened = (events: readonly NumberedEvent[]) =>
    events.map(({ type, actorId, via }) => ({ type, actorId, via }));

  it('deletes the account at once, then the person in Clerk, who can never sign in again', async () => {
    await post(grace, 'Cut 1 is up');
    await memory.relayActivity();

    await memory.account.delete(grace, { deleteMessages: false });

    expect(await identity.users.get(grace.userId)).toMatchObject({
      displayName: 'Deleted user',
      email: null,
      deletedAt: clock.now(),
    });
    expect(happened(await memory.relayActivity())).toEqual([
      { type: 'user.deleted', actorId: grace.userId, via: 'system' },
    ]);
    // What they wrote stays, shown as written by "Deleted user".
    expect(await channel()).toEqual([{ by: 'Deleted user', body: 'Cut 1 is up', deleted: false }]);

    expect(provider.deleted).toEqual([]);
    expect(await memory.privacyJobs.drain()).toMatchObject({ completed: 1, failed: 0 });
    expect(provider.deleted).toEqual(['user_grace']);
    // Even with a session Clerk still honoured, Troupe refuses them.
    provider.signIn('user_grace');
    expect(await identity.identity.authenticate(new Headers())).toEqual({
      ok: false,
      reason: 'deleted',
    });
    expect(logger.entries.map(({ message }) => message)).toEqual(
      expect.arrayContaining(['account deleted', 'identity deleted']),
    );
    expect(JSON.stringify(logger.entries)).not.toContain('@example.com');
  });

  it('deletes every message they wrote when asked, each as if they deleted it', async () => {
    await post(grace, 'Cut 1 is up');
    await post(ada, 'Looks great');
    await post(grace, 'Cut 2 is up');
    await memory.relayActivity();

    await memory.account.delete(grace, { deleteMessages: true });

    expect(await channel()).toEqual([
      { by: 'Deleted user', body: '', deleted: true },
      { by: 'Ada', body: 'Looks great', deleted: false },
      { by: 'Deleted user', body: '', deleted: true },
    ]);
    expect(happened(await memory.relayActivity())).toEqual([
      { type: 'message.deleted', actorId: grace.userId, via: 'web' },
      { type: 'message.deleted', actorId: grace.userId, via: 'web' },
      { type: 'user.deleted', actorId: grace.userId, via: 'system' },
    ]);
  });

  it("is the person's own, in the web app: never their Claude's", async () => {
    await expect(
      memory.account.delete({ ...grace, via: 'claude_code' }, { deleteMessages: true }),
    ).rejects.toMatchObject({ code: 'agent_not_allowed' });

    expect(await identity.users.get(grace.userId)).toMatchObject({ deletedAt: null });
    expect(await memory.privacyJobs.drain()).toMatchObject({ completed: 0 });
  });

  it('deletes once, however often it is asked', async () => {
    await memory.relayActivity();

    await memory.account.delete(grace, { deleteMessages: false });
    await memory.account.delete(grace, { deleteMessages: true });

    expect(happened(await memory.relayActivity())).toEqual([
      { type: 'user.deleted', actorId: grace.userId, via: 'system' },
    ]);
    expect(await memory.privacyJobs.drain()).toMatchObject({ completed: 1 });
    expect(provider.deleted).toEqual(['user_grace']);
  });

  it('keeps asking Clerk until it answers', async () => {
    await memory.account.delete(grace, { deleteMessages: false });
    provider.failure = new Error('Clerk is down');

    expect(await memory.privacyJobs.drain()).toMatchObject({ completed: 0, retried: 1 });
    expect(provider.deleted).toEqual([]);

    provider.failure = null;
    clock.advance({ minutes: 5 });
    expect(await memory.privacyJobs.drain()).toMatchObject({ completed: 1 });
    expect(provider.deleted).toEqual(['user_grace']);
  });
});
