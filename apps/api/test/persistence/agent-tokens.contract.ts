import { randomBytes, randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { type AgentToken, base32 } from '../../src/domain/agent-tokens.js';
import type { Project } from '../../src/domain/projects.js';
import type { AgentTokenRepository } from '../../src/repositories/agent-tokens.js';
import type { ProjectRepository } from '../../src/repositories/projects.js';
import type { UnitOfWork } from '../../src/repositories/unit-of-work.js';
import type { UserRepository } from '../../src/repositories/users.js';

export interface AgentTokenHarness {
  readonly agentTokens: AgentTokenRepository;
  /** For the people and projects tokens belong to. */
  readonly projects: ProjectRepository;
  readonly users: UserRepository;
  /** For the writes that only go with an event (#57). */
  readonly unitOfWork: UnitOfWork;
}

/** The contract every agent token store passes. `create` returns an empty store for each test. */
export function agentTokenContract(name: string, create: () => Promise<AgentTokenHarness>): void {
  describe(`AgentTokenRepository contract (${name})`, () => {
    let agentTokens: AgentTokenRepository;
    let projects: ProjectRepository;
    let users: UserRepository;
    let unitOfWork: UnitOfWork;
    const at = new Date('2026-03-01T09:00:00.000Z');
    const minutes = (count: number) => new Date(at.getTime() + count * 60_000);
    let sequence = 0;

    beforeEach(async () => {
      ({ agentTokens, projects, users, unitOfWork } = await create());
    });

    /** Time-ordered ids, like production's UUIDv7 ones. */
    function nextId(): string {
      sequence += 1;
      return `00000000-0000-7000-8000-${sequence.toString(16).padStart(12, '0')}`;
    }

    async function user(): Promise<string> {
      const id = randomUUID();
      await users.provision({
        id,
        clerkUserId: `user_${id}`,
        email: null,
        emailVerified: false,
        displayName: 'Creator',
        avatarUrl: null,
        timezone: 'UTC',
        clerkUpdatedAt: null,
        createdAt: at,
      });
      return id;
    }

    async function project(createdBy: string): Promise<string> {
      const created: Project = {
        id: nextId(),
        title: 'Spring launch',
        description: null,
        pitchVideoUrl: null,
        plan: null,
        pageStatus: 'draft',
        pageToken: null,
        pageOpenedAt: null,
        pageClosedAt: null,
        timezone: 'Europe/London',
        status: 'forming',
        activatedAt: null,
        completedAt: null,
        cancelledAt: null,
        createdBy,
        createdAt: at,
        updatedAt: at,
        version: 1,
      };
      await projects.insert(created);
      return created.id;
    }

    function token(userId: string, overrides: Partial<AgentToken> = {}): AgentToken {
      return {
        id: nextId(),
        userId,
        name: 'Studio MacBook',
        projectId: null,
        prefix: base32(randomBytes(5)),
        // Not a hash of anything: the store keeps whatever it is given.
        secretHash: randomBytes(32).toString('hex'),
        createdAt: at,
        expiresAt: null,
        lastUsedAt: null,
        revokedAt: null,
        ...overrides,
      };
    }

    async function insert(...rows: AgentToken[]): Promise<void> {
      for (const row of rows) expect(await agentTokens.insert(row)).toBe(true);
    }

    const ids = (rows: readonly AgentToken[]) => rows.map(({ id }) => id);

    it('stores a token as given, found by its prefix, and by id for its person only', async () => {
      const [ada, grace] = [await user(), await user()];
      const projectId = await project(ada);
      const made = token(ada, { projectId, expiresAt: minutes(60), lastUsedAt: minutes(1) });
      await insert(made);

      expect(await agentTokens.getByPrefix(made.prefix)).toEqual(made);
      expect(await agentTokens.get(ada, made.id)).toEqual(made);
      expect(await agentTokens.get(grace, made.id)).toBeNull();
      expect(await agentTokens.getByPrefix('aaaaaaaa')).toBeNull();
    });

    it('adds nothing for a prefix that is taken', async () => {
      const ada = await user();
      const first = token(ada);
      await insert(first);

      expect(await agentTokens.insert(token(ada, { prefix: first.prefix }))).toBe(false);
      expect(await agentTokens.getByPrefix(first.prefix)).toEqual(first);
      expect(ids(await agentTokens.listForUser(ada))).toEqual([first.id]);
    });

    it("lists a person's tokens not revoked, newest first and ties by id, expired ones too", async () => {
      const [ada, grace] = [await user(), await user()];
      const oldest = token(ada);
      const tied = token(ada, { createdAt: minutes(1) });
      const tiedLater = token(ada, { createdAt: minutes(1) });
      const expired = token(ada, { createdAt: minutes(2), expiresAt: minutes(3) });
      const revoked = token(ada, { createdAt: minutes(4), revokedAt: minutes(5) });
      await insert(oldest, tied, tiedLater, expired, revoked, token(grace));

      expect(ids(await agentTokens.listForUser(ada))).toEqual([
        expired.id,
        tiedLater.id,
        tied.id,
        oldest.id,
      ]);
    });

    it('counts the tokens neither revoked nor expired at a time', async () => {
      const [ada, grace] = [await user(), await user()];
      await insert(
        token(ada),
        token(ada, { expiresAt: minutes(11) }),
        // Expired at the very moment counted.
        token(ada, { expiresAt: minutes(10) }),
        token(ada, { revokedAt: minutes(1) }),
        token(grace),
      );

      expect(await agentTokens.countActive(ada, minutes(10))).toBe(2);
      expect(await agentTokens.countActive(ada, minutes(11))).toBe(1);
    });

    it('revokes a token once, and for its person only', async () => {
      const [ada, grace] = [await user(), await user()];
      const made = token(ada);
      await insert(made);

      expect(await agentTokens.revoke(grace, made.id, minutes(1))).toBe(false);
      expect(await agentTokens.revoke(ada, made.id, minutes(2))).toBe(true);
      expect(await agentTokens.revoke(ada, made.id, minutes(3))).toBe(false);
      expect((await agentTokens.get(ada, made.id))?.revokedAt).toEqual(minutes(2));
    });

    it("revokes a person's tokens limited to a project, and returns them", async () => {
      const [ada, grace] = [await user(), await user()];
      const [spring, summer] = [await project(ada), await project(ada)];
      const limited = token(ada, { projectId: spring });
      const revokedBefore = token(ada, { projectId: spring, revokedAt: minutes(1) });
      const elsewhere = token(ada, { projectId: summer });
      const everywhere = token(ada);
      const someoneElses = token(grace, { projectId: spring });
      await insert(limited, revokedBefore, elsewhere, everywhere, someoneElses);

      const revoked = await agentTokens.revokeForProject(spring, ada, minutes(5));
      expect(revoked).toEqual([{ ...limited, revokedAt: minutes(5) }]);
      expect((await agentTokens.get(ada, revokedBefore.id))?.revokedAt).toEqual(minutes(1));
      expect(ids(await agentTokens.listForUser(ada))).toEqual([everywhere.id, elsewhere.id]);
      expect(ids(await agentTokens.listForUser(grace))).toEqual([someoneElses.id]);
    });

    it("deletes every token of a person, and no one else's", async () => {
      const [ada, grace] = [await user(), await user()];
      await insert(token(ada), token(ada, { revokedAt: minutes(1) }), token(grace));

      expect(await agentTokens.deleteForUser(ada)).toBe(2);
      expect(await agentTokens.listForUser(ada)).toEqual([]);
      expect(await agentTokens.listForUser(grace)).toHaveLength(1);
    });

    it('records a use, then another only once the last is old enough', async () => {
      const ada = await user();
      const made = token(ada);
      await insert(made);
      const lastUsed = async () => (await agentTokens.get(ada, made.id))?.lastUsedAt;

      await agentTokens.touch(made.id, minutes(1), minutes(0));
      expect(await lastUsed()).toEqual(minutes(1));
      // The use recorded at minute 1 is not older than minute 1: nothing changes.
      await agentTokens.touch(made.id, minutes(2), minutes(1));
      expect(await lastUsed()).toEqual(minutes(1));
      await agentTokens.touch(made.id, minutes(3), minutes(2));
      expect(await lastUsed()).toEqual(minutes(3));
      await agentTokens.touch(randomUUID(), minutes(4), minutes(4));
    });

    it('records the first use once, so only one caller learns it was the first (#57)', async () => {
      const ada = await user();
      const made = token(ada);
      await insert(made);
      const first = (time: Date, tokenId = made.id) =>
        unitOfWork.run(() => agentTokens.markFirstUse(tokenId, time));

      expect(await first(minutes(1))).toBe(true);
      expect(await first(minutes(2))).toBe(false);
      expect((await agentTokens.get(ada, made.id))?.lastUsedAt).toEqual(minutes(1));
      // A token used before has had its first use.
      const used = token(ada);
      await insert(used);
      await agentTokens.touch(used.id, minutes(3), minutes(0));
      expect(await first(minutes(4), used.id)).toBe(false);
      expect(await first(minutes(4), randomUUID())).toBe(false);
    });

    it('purges tokens revoked or expired before a time, and goes with its project', async () => {
      const ada = await user();
      const spring = await project(ada);
      const revokedLongAgo = token(ada, { revokedAt: minutes(1) });
      const expiredLongAgo = token(ada, { expiresAt: minutes(2) });
      const revokedLately = token(ada, { revokedAt: minutes(10) });
      const expiringLater = token(ada, { expiresAt: minutes(20) });
      const lasting = token(ada);
      const limited = token(ada, { projectId: spring });
      await insert(revokedLongAgo, expiredLongAgo, revokedLately, expiringLater, lasting, limited);

      expect(await agentTokens.purgeEndedBefore(minutes(5))).toBe(2);
      expect(await agentTokens.get(ada, revokedLongAgo.id)).toBeNull();
      expect(await agentTokens.get(ada, expiredLongAgo.id)).toBeNull();
      expect(await agentTokens.get(ada, revokedLately.id)).not.toBeNull();

      await projects.delete(spring);
      expect(await agentTokens.get(ada, limited.id)).toBeNull();
      expect(ids(await agentTokens.listForUser(ada))).toEqual([lasting.id, expiringLater.id]);
    });
  });
}
