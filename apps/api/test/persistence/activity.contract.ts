import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Activity } from '../../src/domain/activity.js';
import { type Audience, canSee, type Viewer } from '../../src/domain/events.js';
import type { Project } from '../../src/domain/projects.js';
import type { ActivityQuery, ActivityRepository } from '../../src/repositories/activity.js';
import type { ProjectRepository } from '../../src/repositories/projects.js';
import type { UserRepository } from '../../src/repositories/users.js';

export interface ActivityHarness {
  readonly activities: ActivityRepository;
  /** For the projects and people that entries point at. */
  readonly projects: ProjectRepository;
  readonly users: UserRepository;
}

/** The contract every activity store passes. `create` returns an empty store for each test. */
export function activityContract(name: string, create: () => Promise<ActivityHarness>): void {
  describe(`ActivityRepository contract (${name})`, () => {
    let activities: ActivityRepository;
    let projects: ProjectRepository;
    let users: UserRepository;
    const at = new Date('2026-03-01T09:00:00.000Z');
    const minutes = (count: number) => new Date(at.getTime() + count * 60_000);
    let sequence = 0;

    beforeEach(async () => {
      ({ activities, projects, users } = await create());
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

    function entry(projectId: string, actorId: string, overrides: Partial<Activity> = {}) {
      const activity: Activity = {
        id: nextId(),
        projectId,
        type: 'terms.proposed',
        actorId,
        via: 'web',
        object: { kind: 'proposal', id: randomUUID() },
        data: { version: 1, split: [{ bps: 5_000 }], notes: null },
        audience: { kind: 'members' },
        createdAt: at,
        ...overrides,
      };
      return activity;
    }

    async function insert(...rows: Activity[]): Promise<void> {
      for (const row of rows) expect(await activities.insert(row)).toBe(true);
    }

    function query(viewer: Viewer, overrides: Partial<ActivityQuery> = {}): ActivityQuery {
      return { viewer, type: null, actorId: null, before: null, limit: 50, ...overrides };
    }

    const owner = (userId: string): Viewer => ({ userId, membership: 'owner' });
    const ids = (rows: readonly Activity[]) => rows.map(({ id }) => id);

    it('stores an entry once, and lists it as it was stored', async () => {
      const ada = await user();
      const projectId = await project(ada);
      const stored = entry(projectId, ada, { via: 'claude_code' });
      const bare = entry(projectId, ada, { object: null, data: {}, via: 'system' });
      const named = entry(projectId, ada, { audience: { kind: 'users', userIds: [ada] } });

      await insert(stored, bare, named);
      // The same event again, however it changed on the way, adds nothing.
      expect(await activities.insert({ ...stored, type: 'terms.withdrawn' })).toBe(false);

      expect(await activities.list(projectId, query(owner(ada)))).toEqual([named, bare, stored]);
    });

    it('lists newest first, ties by id, a page at a time from where the last one ended', async () => {
      const ada = await user();
      const projectId = await project(ada);
      const first = entry(projectId, ada, { createdAt: minutes(0) });
      const tiedLow = entry(projectId, ada, { createdAt: minutes(5) });
      const tiedHigh = entry(projectId, ada, { createdAt: minutes(5) });
      const last = entry(projectId, ada, { createdAt: minutes(10) });
      // Stored out of order: the order comes from the time and the id.
      await insert(tiedHigh, last, first, tiedLow);
      const after = (row: Activity) => ({ createdAt: row.createdAt, id: row.id });

      expect(ids(await activities.list(projectId, query(owner(ada))))).toEqual([
        last.id,
        tiedHigh.id,
        tiedLow.id,
        first.id,
      ]);
      expect(ids(await activities.list(projectId, query(owner(ada), { limit: 1 })))).toEqual([
        last.id,
        tiedHigh.id,
      ]);
      const rest = await activities.list(
        projectId,
        query(owner(ada), { before: after(tiedHigh), limit: 1 }),
      );
      expect(ids(rest)).toEqual([tiedLow.id, first.id]);
      expect(await activities.list(projectId, query(owner(ada), { before: after(first) }))).toEqual(
        [],
      );
    });

    it('lists only the entries the viewer may see, as canSee decides', async () => {
      const [ada, grace, linus] = [await user(), await user(), await user()];
      const projectId = await project(ada);
      const audiences: Audience[] = [
        { kind: 'members' },
        { kind: 'owners' },
        { kind: 'users', userIds: [grace] },
        { kind: 'users', userIds: [ada, linus] },
        { kind: 'users', userIds: [linus] },
        { kind: 'everyone' },
      ];
      const rows = audiences.map((audience, index) =>
        entry(projectId, ada, { audience, createdAt: minutes(index) }),
      );
      await insert(...rows);
      const viewers: Viewer[] = [
        { userId: ada, membership: 'owner' },
        { userId: grace, membership: 'member' },
        { userId: linus, membership: 'owner' },
        { userId: linus, membership: null },
        { userId: randomUUID(), membership: 'member' },
        { userId: grace, membership: 'joining' },
        { userId: linus, membership: 'joining' },
      ];

      for (const viewer of viewers) {
        const visible = rows.filter((row) => canSee(row, viewer)).reverse();
        expect(ids(await activities.list(projectId, query(viewer)))).toEqual(ids(visible));
      }
      // Each viewer above sees something different.
      expect(
        ids(await activities.list(projectId, query({ userId: grace, membership: 'member' }))),
      ).toEqual([rows[5]!.id, rows[2]!.id, rows[0]!.id]);
      // Someone joining (#94) sees what everyone sees and what names them, never the work.
      expect(
        ids(await activities.list(projectId, query({ userId: grace, membership: 'joining' }))),
      ).toEqual([rows[5]!.id, rows[2]!.id]);
    });

    it('narrows to a type or a subject of types, and to one person', async () => {
      const [ada, grace] = [await user(), await user()];
      const projectId = await project(ada);
      const proposed = entry(projectId, ada, { type: 'terms.proposed', createdAt: minutes(1) });
      const accepted = entry(projectId, grace, {
        type: 'terms.member_accepted',
        createdAt: minutes(2),
      });
      const joined = entry(projectId, grace, { type: 'member.joined', createdAt: minutes(3) });
      const lookalike = entry(projectId, ada, { type: 'termsheet.sent', createdAt: minutes(4) });
      await insert(proposed, accepted, joined, lookalike);
      const list = (overrides: Partial<ActivityQuery>) =>
        activities.list(projectId, query(owner(ada), overrides)).then(ids);

      expect(await list({ type: 'terms' })).toEqual([accepted.id, proposed.id]);
      expect(await list({ type: 'terms.proposed' })).toEqual([proposed.id]);
      expect(await list({ type: 'terms.prop' })).toEqual([]);
      // An underscore is a letter here, never a wildcard.
      expect(await list({ type: 'member_joined' })).toEqual([]);
      expect(await list({ type: 'member' })).toEqual([joined.id]);
      expect(await list({ actorId: grace })).toEqual([joined.id, accepted.id]);
      expect(await list({ type: 'terms', actorId: grace })).toEqual([accepted.id]);
      expect(await list({ actorId: randomUUID() })).toEqual([]);
    });

    it("keeps each project's feed apart, and deletes it with its project", async () => {
      const ada = await user();
      const [kept, doomed] = [await project(ada), await project(ada)];
      const keptRow = entry(kept, ada);
      await insert(keptRow, entry(doomed, ada));

      expect(ids(await activities.list(kept, query(owner(ada))))).toEqual([keptRow.id]);
      await projects.delete(doomed);
      expect(await activities.list(doomed, query(owner(ada)))).toEqual([]);
      expect(ids(await activities.list(kept, query(owner(ada))))).toEqual([keptRow.id]);
    });
  });
}
