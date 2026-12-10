import { randomBytes, randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AgentToolCall } from '../../src/domain/agent-calls.js';
import { type AgentToken, base32 } from '../../src/domain/agent-tokens.js';
import type { Project } from '../../src/domain/projects.js';
import type { AgentTokenRepository } from '../../src/repositories/agent-tokens.js';
import type { AgentToolCallRepository } from '../../src/repositories/agent-tool-calls.js';
import type { ProjectRepository } from '../../src/repositories/projects.js';
import type { UserRepository } from '../../src/repositories/users.js';

export interface AgentToolCallHarness {
  readonly agentToolCalls: AgentToolCallRepository;
  /** For the tokens calls come with, and the people and projects tokens belong to. */
  readonly agentTokens: AgentTokenRepository;
  readonly projects: ProjectRepository;
  readonly users: UserRepository;
}

/** The contract every audit of agents' calls passes. `create` returns an empty store each time. */
export function agentToolCallContract(
  name: string,
  create: () => Promise<AgentToolCallHarness>,
): void {
  describe(`AgentToolCallRepository contract (${name})`, () => {
    let agentToolCalls: AgentToolCallRepository;
    let agentTokens: AgentTokenRepository;
    let projects: ProjectRepository;
    let users: UserRepository;
    const at = new Date('2026-03-01T09:00:00.000Z');
    const minutes = (count: number) => new Date(at.getTime() + count * 60_000);
    let sequence = 0;

    beforeEach(async () => {
      ({ agentToolCalls, agentTokens, projects, users } = await create());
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

    async function token(userId: string, projectId: string | null = null): Promise<AgentToken> {
      const made: AgentToken = {
        id: nextId(),
        userId,
        name: 'Studio MacBook',
        projectId,
        prefix: base32(randomBytes(5)),
        secretHash: randomBytes(32).toString('hex'),
        createdAt: at,
        expiresAt: null,
        lastUsedAt: null,
        revokedAt: null,
      };
      expect(await agentTokens.insert(made)).toBe(true);
      return made;
    }

    function call(made: AgentToken, overrides: Partial<AgentToolCall> = {}): AgentToolCall {
      return {
        id: nextId(),
        tokenId: made.id,
        userId: made.userId,
        tool: 'list_projects',
        projectId: null,
        outcome: 'ok',
        errorCode: null,
        durationMs: 12,
        createdAt: at,
        ...overrides,
      };
    }

    async function insert(...calls: AgentToolCall[]): Promise<void> {
      for (const each of calls) await agentToolCalls.insert(each);
    }

    const ids = (rows: readonly AgentToolCall[]) => rows.map(({ id }) => id);

    it("stores calls as given, and lists a token's newest first, ties by id", async () => {
      const ada = await user();
      const [studio, laptop] = [await token(ada), await token(ada)];
      const oldest = call(studio, { projectId: randomUUID() });
      const tied = call(studio, { createdAt: minutes(1) });
      const tiedLater = call(studio, {
        createdAt: minutes(1),
        outcome: 'error',
        errorCode: 'project_not_found',
        durationMs: 0,
      });
      await insert(oldest, tied, tiedLater, call(laptop, { createdAt: minutes(2) }));

      expect(await agentToolCalls.listForToken(studio.id, 10)).toEqual([tiedLater, tied, oldest]);
      expect(ids(await agentToolCalls.listForToken(studio.id, 2))).toEqual([tiedLater.id, tied.id]);
      expect(await agentToolCalls.listForToken(randomUUID(), 10)).toEqual([]);
    });

    it('purges calls made before a time', async () => {
      const ada = await user();
      const studio = await token(ada);
      const old = call(studio);
      const recent = call(studio, { createdAt: minutes(5) });
      await insert(old, recent);

      expect(await agentToolCalls.purgeBefore(minutes(5))).toBe(1);
      expect(ids(await agentToolCalls.listForToken(studio.id, 10))).toEqual([recent.id]);
    });

    it('counts the calls made since a time by tool, and their errors, the most called first (#59)', async () => {
      expect(await agentToolCalls.statsSince(at)).toEqual([]);
      const studio = await token(await user());
      const failed = { outcome: 'error', errorCode: 'internal_error' } as const;
      await insert(
        call(studio, { tool: 'old_tool', createdAt: minutes(-1) }),
        call(studio, { tool: 'list_tasks' }),
        call(studio, { tool: 'list_tasks', createdAt: minutes(1), ...failed }),
        call(studio, { tool: 'list_tasks', createdAt: minutes(2) }),
        call(studio, { tool: 'start_work', createdAt: minutes(3), ...failed }),
        call(studio, { tool: 'add_note', createdAt: minutes(3) }),
      );

      expect(await agentToolCalls.statsSince(at)).toEqual([
        { tool: 'list_tasks', calls: 3, errors: 1 },
        { tool: 'add_note', calls: 1, errors: 0 },
        { tool: 'start_work', calls: 1, errors: 1 },
      ]);
      expect(await agentToolCalls.statsSince(minutes(4))).toEqual([]);
    });

    it('goes with its token, whether its person deleted it or its project went', async () => {
      const [ada, grace] = [await user(), await user()];
      const spring = await project(ada);
      const [adas, limited, graces] = [
        await token(ada),
        await token(ada, spring),
        await token(grace),
      ];
      await insert(call(adas), call(limited, { projectId: spring }), call(graces));

      await projects.delete(spring);
      expect(await agentToolCalls.listForToken(limited.id, 10)).toEqual([]);
      expect(await agentToolCalls.listForToken(adas.id, 10)).toHaveLength(1);

      expect(await agentTokens.deleteForUser(ada)).toBe(1);
      expect(await agentToolCalls.listForToken(adas.id, 10)).toEqual([]);
      expect(await agentToolCalls.listForToken(graces.id, 10)).toHaveLength(1);
    });
  });
}
