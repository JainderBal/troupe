import { beforeEach, describe, expect, it } from 'vitest';
import { MAX_AGENT_TOKENS } from '../domain/agent-tokens.js';
import { Conflict, Forbidden, NotFound, Validation } from '../domain/errors.js';
import type { Project } from '../domain/projects.js';
import type { Actor } from '../domain/users.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';

const TOKEN = /^trp_([a-z2-7]{8})_[a-z2-7]{32}$/;

describe('AgentTokenService', () => {
  let clock: FixedClock;
  let logger: MemoryLogger;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  let ada: Actor;
  let grace: Actor;
  let spring: Project;
  /** Ada's second project, which Grace is in too. */
  let summer: Project;

  beforeEach(async () => {
    clock = new FixedClock('2026-02-01T10:00:00.000Z');
    logger = new MemoryLogger();
    const ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    memory = createMemoryProjects(identity, { clock, ids, logger });
    [ada, grace] = [await signIn('ada'), await signIn('grace')];
    ({ project: spring } = await memory.projects.create(ada, { title: 'Spring launch' }));
    ({ project: summer } = await memory.projects.create(ada, { title: 'Summer tour' }));
    await addMember(memory, spring.id, grace.userId);
    await addMember(memory, summer.id, grace.userId);
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  const agent = (actor: Actor): Actor => ({ ...actor, via: 'claude_code' });

  async function make(actor: Actor, input: Parameters<MemoryProjects['agentTokens']['create']>[1]) {
    return memory.agentTokens.create(actor, input);
  }

  async function caller(secret: string): Promise<Actor> {
    const result = await memory.agentTokens.authenticate(`Bearer ${secret}`);
    if (!result.ok) throw new Error(`refused: ${result.reason}`);
    return result.actor;
  }

  async function refusal(authorization: string | null) {
    const result = await memory.agentTokens.authenticate(authorization);
    return result.ok ? 'accepted' : result.reason;
  }

  function outbox(type: string) {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()].filter(
      (event) => event.type === type,
    );
  }

  async function failure(action: () => Promise<unknown>): Promise<unknown> {
    try {
      await action();
    } catch (error) {
      return error;
    }
    throw new Error('expected a failure');
  }

  describe('create', () => {
    it('shows the token once, keeps only its keyed hash, and logs only its prefix', async () => {
      const issued = await make(ada, { name: ' Studio  MacBook ' });

      expect(issued.secret).toMatch(TOKEN);
      expect(issued.token).toMatchObject({
        userId: ada.userId,
        name: 'Studio MacBook',
        projectId: null,
        prefix: TOKEN.exec(issued.secret)?.[1],
        createdAt: clock.now(),
        expiresAt: null,
        lastUsedAt: null,
        revokedAt: null,
      });
      expect(issued).toMatchObject({ status: 'active', project: null });
      const [stored] = await memory.agentTokenRepository.listForUser(ada.userId);
      expect(stored?.secretHash).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(stored)).not.toContain(issued.secret.slice(13));
      expect(JSON.stringify(logger.entries)).not.toContain(issued.secret.slice(13));
      expect(
        logger.entries.find(({ message }) => message === 'agent token created')?.fields,
      ).toEqual({
        tokenId: issued.token.id,
        prefix: `trp_${issued.token.prefix}`,
        projectId: null,
        expiresAt: null,
      });
    });

    it("records that it was made on its person's own stream, without the secret", async () => {
      const issued = await make(ada, { name: 'Laptop', projectId: spring.id });

      const [created] = outbox('agent_token.created');
      expect(created).toMatchObject({
        projectId: null,
        actorId: ada.userId,
        via: 'web',
        audience: { kind: 'users', userIds: [ada.userId] },
        payload: {
          tokenId: issued.token.id,
          prefix: `trp_${issued.token.prefix}`,
          limitedTo: spring.id,
        },
      });
      expect(JSON.stringify(created)).not.toContain(issued.secret);
    });

    it('limits a token to a project its person is in, and to no other', async () => {
      const issued = await make(ada, { name: 'Laptop', projectId: spring.id });
      expect(issued.token.projectId).toBe(spring.id);
      expect(issued.project).toEqual({ id: spring.id, title: 'Spring launch' });

      const margaret = await signIn('margaret');
      const { project: theirs } = await memory.projects.create(margaret, { title: 'Theirs' });
      for (const projectId of [theirs.id, 'not-a-project']) {
        const error = await failure(() => make(ada, { name: 'Laptop', projectId }));
        expect(error).toBeInstanceOf(NotFound);
        expect((error as NotFound).code).toBe('project_not_found');
      }
    });

    it('expires after the days chosen, or never', async () => {
      const issued = await make(ada, { name: 'Laptop', expiresInDays: 30 });
      expect(issued.token.expiresAt).toEqual(new Date('2026-03-03T10:00:00.000Z'));
    });

    it('refuses a token without a name, or with a lifetime out of range', async () => {
      for (const input of [{ name: '  ' }, { name: 'Laptop', expiresInDays: 400 }]) {
        const error = await failure(() => make(ada, input));
        expect(error).toBeInstanceOf(Validation);
        expect((error as Validation).code).toBe('token_invalid');
      }
    });

    it(`allows ${MAX_AGENT_TOKENS} working tokens at a time; revoked and expired ones make room`, async () => {
      const first = await make(ada, { name: 'Expiring', expiresInDays: 1 });
      const second = await make(ada, { name: 'Revoked' });
      for (let count = 2; count < MAX_AGENT_TOKENS; count += 1) {
        await make(ada, { name: `Laptop ${count}` });
      }
      const error = await failure(() => make(ada, { name: 'One too many' }));
      expect(error).toBeInstanceOf(Conflict);
      expect((error as Conflict).code).toBe('too_many_tokens');
      // Someone else's tokens are their own.
      await make(grace, { name: 'Laptop' });

      await memory.agentTokens.revoke(ada, second.token.id);
      await make(ada, { name: 'In its place' });
      clock.advance({ days: 1 });
      expect(
        (await memory.agentTokens.list(ada)).find(({ token }) => token.id === first.token.id),
      ).toMatchObject({ status: 'expired' });
      await make(ada, { name: 'In the place of the expired one' });
    });

    it('never lets an agent make, list or revoke tokens, a project-limited one included', async () => {
      const { token } = await make(ada, { name: 'Laptop' });
      for (const actor of [agent(ada), { ...agent(ada), projectId: spring.id }]) {
        for (const action of [
          () => memory.agentTokens.create(actor, { name: 'Another' }),
          () => memory.agentTokens.list(actor),
          () => memory.agentTokens.revoke(actor, token.id),
        ]) {
          const error = await failure(action);
          expect(error).toBeInstanceOf(Forbidden);
          expect((error as Forbidden).code).toBe('agent_not_allowed');
        }
      }
    });
  });

  describe('list and revoke', () => {
    it("lists the person's tokens newest first: expired ones marked, revoked ones gone", async () => {
      const revoked = await make(ada, { name: 'Old laptop' });
      clock.advance({ minutes: 1 });
      const limited = await make(ada, { name: 'Studio', projectId: summer.id });
      clock.advance({ minutes: 1 });
      const expiring = await make(ada, { name: 'Borrowed', expiresInDays: 1 });
      await make(grace, { name: 'Grace laptop' });
      await memory.agentTokens.revoke(ada, revoked.token.id);
      clock.advance({ days: 2 });

      const listed = await memory.agentTokens.list(ada);
      expect(listed.map(({ token, status, project }) => [token.id, status, project])).toEqual([
        [expiring.token.id, 'expired', null],
        [limited.token.id, 'active', { id: summer.id, title: 'Summer tour' }],
      ]);
      expect(JSON.stringify(listed)).not.toContain(limited.secret);
    });

    it("revokes a token once; someone else's, or one that does not exist, is not found", async () => {
      const { token } = await make(ada, { name: 'Laptop' });
      for (const [actor, tokenId] of [
        [grace, token.id],
        [ada, 'not-a-token'],
        [ada, '00000000-0000-7000-8000-000000000999'],
      ] as const) {
        const error = await failure(() => memory.agentTokens.revoke(actor, tokenId));
        expect((error as NotFound).code).toBe('token_not_found');
      }

      await memory.agentTokens.revoke(ada, token.id);
      expect(outbox('agent_token.revoked')).toMatchObject([
        {
          projectId: null,
          via: 'web',
          audience: { kind: 'users', userIds: [ada.userId] },
          payload: { tokenId: token.id, reason: 'revoked' },
        },
      ]);
      const again = await failure(() => memory.agentTokens.revoke(ada, token.id));
      expect((again as NotFound).code).toBe('token_not_found');
    });
  });

  describe('current', () => {
    it('shows an agent the token it came with, and its project, as the list would', async () => {
      const limited = await make(ada, { name: 'Studio', projectId: summer.id, expiresInDays: 7 });
      const everywhere = await make(ada, { name: 'Laptop' });

      const viaLimited = await caller(limited.secret);
      expect(await memory.agentTokens.current(viaLimited, limited.token.id)).toEqual({
        // Signing in with it just now counted as using it.
        token: { ...limited.token, lastUsedAt: clock.now() },
        status: 'active',
        project: { id: summer.id, title: 'Summer tour' },
      });
      const viaEverywhere = await caller(everywhere.secret);
      expect(await memory.agentTokens.current(viaEverywhere, everywhere.token.id)).toMatchObject({
        token: { id: everywhere.token.id, name: 'Laptop', projectId: null },
        project: null,
      });
      expect(
        JSON.stringify(await memory.agentTokens.current(viaEverywhere, everywhere.token.id)),
      ).not.toContain(everywhere.secret);
    });

    it("answers someone else's token, or one revoked meanwhile, as not found", async () => {
      const { token, secret } = await make(ada, { name: 'Laptop' });
      const viaToken = await caller(secret);

      const theirs = await failure(() => memory.agentTokens.current(agent(grace), token.id));
      expect((theirs as NotFound).code).toBe('token_not_found');
      await memory.agentTokens.revoke(ada, token.id);
      const revoked = await failure(() => memory.agentTokens.current(viaToken, token.id));
      expect((revoked as NotFound).code).toBe('token_not_found');
    });
  });

  describe('authenticate', () => {
    it("acts as the token's person through Claude Code, limited to its project if it is", async () => {
      const everywhere = await make(ada, { name: 'Laptop' });
      const limited = await make(ada, { name: 'Studio', projectId: spring.id });

      expect(await caller(everywhere.secret)).toEqual({ userId: ada.userId, via: 'claude_code' });
      expect(await caller(limited.secret)).toEqual({
        userId: ada.userId,
        via: 'claude_code',
        projectId: spring.id,
      });
      const lowercase = await memory.agentTokens.authenticate(`bearer ${everywhere.secret}`);
      expect(lowercase.ok).toBe(true);
    });

    it('refuses a missing, malformed, unknown or altered token, and logs no secret', async () => {
      const { secret } = await make(ada, { name: 'Laptop' });
      const last = secret.at(-1) === 'a' ? 'b' : 'a';
      const altered = `${secret.slice(0, -1)}${last}`;
      const unknown = `trp_${'a'.repeat(8)}_${'b'.repeat(32)}`;

      expect(await refusal(null)).toBe('missing');
      expect(await refusal('  ')).toBe('missing');
      for (const authorization of [
        `Basic ${secret}`,
        'Bearer',
        'Bearer trp_short',
        `Bearer ${secret} extra`,
        `Bearer ${unknown}`,
        `Bearer ${altered}`,
        `Bearer ${secret.toUpperCase()}`,
      ]) {
        expect(await refusal(authorization), authorization).toBe('invalid');
      }
      expect(JSON.stringify(logger.entries)).not.toContain(secret.slice(13));
      expect(JSON.stringify(logger.entries)).not.toContain(altered.slice(13));
    });

    it('refuses a token once revoked or expired, and one whose account was deleted', async () => {
      const revoked = await make(ada, { name: 'Revoked' });
      const expiring = await make(ada, { name: 'Expiring', expiresInDays: 1 });
      const graces = await make(grace, { name: 'Grace laptop' });
      await memory.agentTokens.revoke(ada, revoked.token.id);
      expect(await refusal(`Bearer ${revoked.secret}`)).toBe('revoked');
      expect(await refusal(`Bearer ${expiring.secret}`)).toBe('accepted');

      clock.advance({ days: 1 });
      expect(await refusal(`Bearer ${expiring.secret}`)).toBe('expired');

      const user = await identity.users.get(grace.userId);
      await identity.unitOfWork.run(() =>
        identity.users.anonymize(user!.clerkUserId, {
          id: 'unused',
          timezone: 'UTC',
          at: clock.now(),
        }),
      );
      expect(await refusal(`Bearer ${graces.secret}`)).toBe('deleted');
    });

    it('records when a token was last used, at most once a minute', async () => {
      const { token, secret } = await make(ada, { name: 'Laptop' });
      const lastUsed = async () =>
        (await memory.agentTokenRepository.get(ada.userId, token.id))?.lastUsedAt;

      await caller(secret);
      expect(await lastUsed()).toEqual(new Date('2026-02-01T10:00:00.000Z'));
      clock.advance({ seconds: 59 });
      await caller(secret);
      expect(await lastUsed()).toEqual(new Date('2026-02-01T10:00:00.000Z'));
      clock.advance({ seconds: 2 });
      await caller(secret);
      expect(await lastUsed()).toEqual(new Date('2026-02-01T10:01:01.000Z'));
    });

    it('tells its person when it is first used, once, though two calls race to it (#57)', async () => {
      const { token, secret } = await make(ada, { name: 'Laptop', projectId: spring.id });

      await Promise.all([caller(secret), caller(secret)]);
      clock.advance({ minutes: 5 });
      await caller(secret);

      const firstUses = outbox('agent_token.first_used');
      expect(firstUses).toHaveLength(1);
      expect(firstUses[0]).toMatchObject({
        projectId: null,
        actorId: ada.userId,
        via: 'claude_code',
        audience: { kind: 'users', userIds: [ada.userId] },
        payload: { tokenId: token.id, prefix: `trp_${token.prefix}`, limitedTo: spring.id },
      });
      expect(JSON.stringify(firstUses[0])).not.toContain(secret);
      expect((await memory.agentTokenRepository.get(ada.userId, token.id))?.lastUsedAt).toEqual(
        new Date('2026-02-01T10:05:00.000Z'),
      );
    });
  });

  describe('a token limited to a project', () => {
    it('finds nothing in any other project, as if it did not exist', async () => {
      const { secret } = await make(ada, { name: 'Studio', projectId: spring.id });
      const limited = await caller(secret);

      expect((await memory.projects.get(limited, spring.id)).project.id).toBe(spring.id);
      for (const action of [
        () => memory.projects.get(limited, summer.id),
        () => memory.activity.list(limited, summer.id),
        () => memory.tasks.list(limited, summer.id),
        () => memory.tasks.listMine(limited, { projectId: summer.id }),
      ]) {
        const error = await failure(action);
        expect(error).toBeInstanceOf(NotFound);
        expect((error as NotFound).code).toBe('project_not_found');
      }
    });

    it('lists only its project, its tasks and what is unread there', async () => {
      for (const project of [spring, summer]) {
        await memory.tasks.create(ada, project.id, {
          title: `Edit the ${project.title} trailer`,
          assigneeId: ada.userId,
        });
        const [general] = await memory.chat.channels(grace, project.id);
        await memory.chat.post(grace, project.id, general!.channel.id, { body: 'Cut 1 is up' });
      }
      const { secret } = await make(ada, { name: 'Studio', projectId: spring.id });
      const limited = await caller(secret);
      const everywhere = await caller((await make(ada, { name: 'Laptop' })).secret);

      const titles = async (actor: Actor) =>
        (await memory.projects.list(actor)).items.map(({ project }) => project.title);
      expect(await titles(everywhere)).toEqual(['Summer tour', 'Spring launch']);
      expect(await titles(limited)).toEqual(['Spring launch']);
      expect((await memory.projects.list(limited, { status: 'active' })).items).toEqual([]);

      const mine = async (actor: Actor) =>
        (await memory.tasks.listMine(actor)).items.map(({ task }) => task.projectId);
      expect((await mine(everywhere)).toSorted()).toEqual([spring.id, summer.id].toSorted());
      expect(await mine(limited)).toEqual([spring.id]);

      const unread = async (actor: Actor) =>
        (await memory.reads.unread(actor)).projects.map(({ projectId }) => projectId);
      expect((await unread(everywhere)).toSorted()).toEqual([spring.id, summer.id].toSorted());
      expect(await unread(limited)).toEqual([spring.id]);
    });
  });

  describe('when access ends', () => {
    it("revokes a leaver's tokens limited to that project, and keeps the rest", async () => {
      const limited = await make(grace, { name: 'Studio', projectId: spring.id });
      const elsewhere = await make(grace, { name: 'Tour laptop', projectId: summer.id });
      const everywhere = await make(grace, { name: 'Laptop' });

      expect(await memory.agentTokens.revokeForLeaver(spring.id, grace.userId)).toBe(1);
      expect(await refusal(`Bearer ${limited.secret}`)).toBe('revoked');
      expect(await refusal(`Bearer ${elsewhere.secret}`)).toBe('accepted');
      expect(await refusal(`Bearer ${everywhere.secret}`)).toBe('accepted');
      expect(outbox('agent_token.revoked')).toMatchObject([
        {
          projectId: null,
          actorId: grace.userId,
          via: 'system',
          audience: { kind: 'users', userIds: [grace.userId] },
          payload: { tokenId: limited.token.id, limitedTo: spring.id, reason: 'left_project' },
        },
      ]);
      expect(await memory.agentTokens.revokeForLeaver(spring.id, grace.userId)).toBe(0);
    });

    it("deletes every token of a deleted account, and no one else's", async () => {
      await make(grace, { name: 'Laptop' });
      await make(grace, { name: 'Studio', projectId: spring.id });
      const adas = await make(ada, { name: 'Laptop' });

      expect(await memory.agentTokens.forgetUser(grace.userId)).toBe(2);
      expect(await memory.agentTokenRepository.listForUser(grace.userId)).toEqual([]);
      expect(await refusal(`Bearer ${adas.secret}`)).toBe('accepted');
    });
  });
});
