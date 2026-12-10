import { beforeEach, describe, expect, it } from 'vitest';
import { Validation } from '../domain/errors.js';
import type { NumberedEvent } from '../domain/events.js';
import type { Project } from '../domain/projects.js';
import type { Actor } from '../domain/users.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';

describe('SecurityEventService', () => {
  let clock: FixedClock;
  let logger: MemoryLogger;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  let ada: Actor;
  let grace: Actor;
  let spring: Project;

  beforeEach(async () => {
    clock = new FixedClock('2027-02-01T10:00:00.000Z');
    logger = new MemoryLogger();
    const ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    memory = createMemoryProjects(identity, { clock, ids, logger });
    [ada, grace] = [await signIn('ada'), await signIn('grace')];
    ({ project: spring } = await memory.projects.create(ada, { title: 'Spring launch' }));
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  /** Hands every event recorded since the last call to the log, as the consumer would. */
  async function relay(): Promise<NumberedEvent[]> {
    const events = await memory.relayActivity();
    for (const event of events) {
      await memory.unitOfWork.run(() => memory.securityEvents.record(event));
    }
    return events;
  }

  async function log(actor: Actor, cursor?: string) {
    const page = await memory.securityEvents.list(actor, { limit: 2, cursor });
    return {
      entries: page.items.map(({ event, actor: by }) => ({
        type: event.type,
        by: by?.displayName ?? null,
        via: event.via,
      })),
      nextCursor: page.nextCursor,
    };
  }

  it("keeps a token's life in its person's log, newest first, with who did each thing", async () => {
    const { token, secret } = await memory.agentTokens.create(ada, { name: 'Laptop' });
    clock.advance({ minutes: 1 });
    const used = await memory.agentTokens.authenticate(`Bearer ${secret}`);
    expect(used.ok).toBe(true);
    clock.advance({ minutes: 1 });
    await memory.agentTokens.revoke(ada, token.id);
    await relay();

    const first = await log(ada);
    expect(first.entries).toEqual([
      { type: 'agent_token.revoked', by: 'ada', via: 'web' },
      { type: 'agent_token.first_used', by: 'ada', via: 'claude_code' },
    ]);
    expect(first.nextCursor).not.toBeNull();
    const rest = await log(ada, first.nextCursor!);
    expect(rest).toEqual({
      entries: [{ type: 'agent_token.created', by: 'ada', via: 'web' }],
      nextCursor: null,
    });
    // Ada's tokens are hers alone.
    expect((await log(grace)).entries).toEqual([]);
  });

  it('keeps a role change in the log of the member whose role it is, whoever changed it', async () => {
    const membership = await addMember(memory, spring.id, grace.userId);
    clock.advance({ minutes: 1 });
    await memory.members.changeRole(ada, spring.id, membership.id, 'owner');
    await relay();

    const { items } = await memory.securityEvents.list(grace, {});
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      event: {
        userId: grace.userId,
        type: 'member.role_changed',
        projectId: spring.id,
        actorId: ada.userId,
        details: { membershipId: membership.id, userId: grace.userId, from: 'member', to: 'owner' },
      },
      actor: { id: ada.userId, displayName: 'ada' },
    });
    expect((await log(ada)).entries).toEqual([]);
  });

  it('keeps each event once however often it is delivered, and skips the rest', async () => {
    await memory.agentTokens.create(ada, { name: 'Laptop' });
    const events = await relay();
    const made = events.find(({ type }) => type === 'agent_token.created')!;
    const other = events.find(({ type }) => type === 'project.created')!;

    const again = await memory.unitOfWork.run(() => memory.securityEvents.record(made));
    const skipped = await memory.unitOfWork.run(() => memory.securityEvents.record(other));

    expect([again, skipped]).toEqual(['duplicate', 'skipped']);
    expect((await log(ada)).entries).toHaveLength(1);
  });

  it('refuses a cursor no page handed out', async () => {
    const refused = memory.securityEvents.list(ada, { cursor: 'not-a-cursor' });
    await expect(refused).rejects.toBeInstanceOf(Validation);
    await expect(refused).rejects.toMatchObject({ code: 'invalid_cursor' });
  });

  it("forgets a deleted account's log, and no one else's", async () => {
    const membership = await addMember(memory, spring.id, grace.userId);
    await memory.members.changeRole(ada, spring.id, membership.id, 'owner');
    await memory.agentTokens.create(ada, { name: 'Laptop' });
    await relay();

    expect(await memory.securityEvents.forgetUser(ada.userId)).toBe(1);
    expect(await memory.securityEvents.forgetUser(ada.userId)).toBe(0);
    expect((await log(ada)).entries).toEqual([]);
    expect((await log(grace)).entries).toHaveLength(1);
    expect(logger.entries.some(({ message }) => message === 'security events deleted')).toBe(true);
  });
});
