import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Brief, BriefFacts } from '../../src/domain/briefs.js';
import type { Project, ProjectStatus } from '../../src/domain/projects.js';
import type { BriefRepository } from '../../src/repositories/briefs.js';
import type { ProjectRepository } from '../../src/repositories/projects.js';
import type { UserRepository } from '../../src/repositories/users.js';

export interface BriefHarness {
  readonly briefs: BriefRepository;
  /** For the projects and people they point at. */
  readonly projects: ProjectRepository;
  readonly users: UserRepository;
}

function ids(rows: readonly { readonly id: string }[]): string[] {
  return rows.map((row) => row.id);
}

const NOTHING = { items: [], total: 0 };

/** The contract every store of briefs (#31) passes, each test on an empty one. */
export function briefContract(name: string, create: () => Promise<BriefHarness>): void {
  describe(`BriefRepository contract (${name})`, () => {
    let harness: BriefHarness;
    let ada: string;
    let spring: string;
    let summer: string;
    const at = new Date('2026-03-01T09:00:00.000Z');
    let sequence = 0;

    /** Time-ordered ids, like production's UUIDv7 ones. */
    function nextId(): string {
      sequence += 1;
      return `00000000-0000-7000-8000-${sequence.toString(16).padStart(12, '0')}`;
    }

    function minutes(n: number): Date {
      return new Date(at.getTime() + n * 60_000);
    }

    async function person(): Promise<string> {
      const id = randomUUID();
      await harness.users.provision({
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

    async function project(status: ProjectStatus = 'active', timezone = 'UTC'): Promise<string> {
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
        timezone,
        status,
        activatedAt: status === 'forming' ? null : at,
        completedAt: status === 'done' ? at : null,
        cancelledAt: status === 'cancelled' ? at : null,
        createdBy: ada,
        createdAt: at,
        updatedAt: at,
        version: 1,
      };
      await harness.projects.insert(created);
      return created.id;
    }

    function brief(overrides: Partial<Brief> = {}): Brief {
      const day = overrides.day ?? '2026-03-01';
      const facts: BriefFacts = {
        day,
        since: at.toISOString(),
        done: NOTHING,
        inProgress: {
          items: [
            {
              taskId: randomUUID(),
              ref: 'T-1',
              title: 'Cut the trailer',
              assignee: { userId: ada, name: 'Ada' },
              dueDate: '2026-03-02',
            },
          ],
          total: 1,
        },
        blocked: NOTHING,
        inReview: NOTHING,
        overdue: NOTHING,
        dueSoon: NOTHING,
        proposals: NOTHING,
        terms: { version: 1, waitingOn: [{ userId: ada, name: 'Ada' }] },
      };
      return {
        id: nextId(),
        projectId: spring,
        kind: 'daily',
        day,
        since: at,
        facts,
        summary: '1 task is in progress.',
        writer: 'template',
        model: null,
        messageId: null,
        requestedBy: null,
        createdAt: minutes(5),
        ...overrides,
      };
    }

    beforeEach(async () => {
      harness = await create();
      ada = await person();
      spring = await project();
      summer = await project();
    });

    it('keeps a brief as written, in its project only', async () => {
      const written = brief({ writer: 'claude', model: 'claude-opus-5-5' });
      expect(await harness.briefs.insert(written)).toBe(true);
      expect(await harness.briefs.get(spring, written.id)).toEqual(written);
      expect(await harness.briefs.get(summer, written.id)).toBeNull();
      expect(await harness.briefs.get(spring, randomUUID())).toBeNull();
    });

    it('keeps one daily brief a project a day, and any number asked for', async () => {
      const daily = brief();
      expect(await harness.briefs.insert(daily)).toBe(true);
      // Written again, by a second job: nothing more is kept.
      expect(await harness.briefs.insert(brief())).toBe(false);
      expect(await harness.briefs.insert(daily)).toBe(false);
      const asked = () => brief({ kind: 'on_demand', requestedBy: ada });
      expect(await harness.briefs.insert(asked())).toBe(true);
      expect(await harness.briefs.insert(asked())).toBe(true);
      expect(await harness.briefs.insert(brief({ day: '2026-03-02' }))).toBe(true);
      expect(await harness.briefs.insert(brief({ projectId: summer }))).toBe(true);
      expect((await harness.briefs.findDaily(spring, '2026-03-01'))?.id).toBe(daily.id);
      expect(await harness.briefs.findDaily(spring, '2026-03-03')).toBeNull();
      expect(await harness.briefs.findDaily(randomUUID(), '2026-03-01')).toBeNull();
      const kept = await harness.briefs.list(spring, { before: null, limit: 50 });
      expect(kept).toHaveLength(4);
      expect(
        kept
          .filter(({ kind }) => kind === 'daily')
          .map(({ day }) => day)
          .sort(),
      ).toEqual(['2026-03-01', '2026-03-02']);
    });

    it('records the message a brief was posted as', async () => {
      const written = brief();
      await harness.briefs.insert(written);
      const messageId = randomUUID();
      await harness.briefs.setMessage(spring, written.id, messageId);
      expect(await harness.briefs.get(spring, written.id)).toEqual({ ...written, messageId });
      await expect(harness.briefs.setMessage(summer, written.id, messageId)).rejects.toMatchObject({
        code: 'brief_not_found',
      });
    });

    it('lists briefs newest first, ties by id, from just before a position', async () => {
      const first = brief({ createdAt: minutes(1) });
      const second = brief({ kind: 'on_demand', requestedBy: ada, createdAt: minutes(2) });
      const third = brief({ kind: 'on_demand', requestedBy: ada, createdAt: minutes(2) });
      const elsewhere = brief({ projectId: summer, createdAt: minutes(3) });
      for (const written of [first, second, third, elsewhere]) await harness.briefs.insert(written);

      expect(ids(await harness.briefs.list(spring, { before: null, limit: 50 }))).toEqual(
        ids([third, second, first]),
      );
      expect(ids(await harness.briefs.list(spring, { before: null, limit: 1 }))).toEqual(
        ids([third, second]),
      );
      const before = { createdAt: third.createdAt, id: third.id };
      expect(ids(await harness.briefs.list(spring, { before, limit: 50 }))).toEqual(
        ids([second, first]),
      );
      expect((await harness.briefs.latest(spring))?.id).toBe(third.id);
      expect((await harness.briefs.latest(summer))?.id).toBe(elsewhere.id);
      expect(await harness.briefs.latest(await project())).toBeNull();
    });

    it("lists the projects still running, with their newest daily brief's day", async () => {
      const forming = await project('forming', 'America/Los_Angeles');
      await project('done');
      await harness.briefs.insert(brief({ day: '2026-03-02' }));
      await harness.briefs.insert(brief({ day: '2026-03-01' }));
      // A brief asked for is not the daily one.
      await harness.briefs.insert(
        brief({ kind: 'on_demand', requestedBy: ada, day: '2026-03-03' }),
      );

      const candidates = await harness.briefs.listDailyCandidates();
      expect(candidates.sort((a, b) => (a.projectId < b.projectId ? -1 : 1))).toEqual([
        { projectId: spring, timezone: 'UTC', lastDailyDay: '2026-03-02' },
        { projectId: summer, timezone: 'UTC', lastDailyDay: null },
        { projectId: forming, timezone: 'America/Los_Angeles', lastDailyDay: null },
      ]);
    });

    it('lets its briefs go with their project', async () => {
      const written = brief();
      await harness.briefs.insert(written);
      await harness.projects.delete(spring);
      expect(await harness.briefs.get(spring, written.id)).toBeNull();
      expect(await harness.briefs.latest(spring)).toBeNull();
    });
  });
}
