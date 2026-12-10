import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Asset } from '../../src/domain/assets.js';
import { NotFound } from '../../src/domain/errors.js';
import type { Task } from '../../src/domain/tasks.js';
import type { AssetRepository } from '../../src/repositories/assets.js';
import type { ProjectRepository } from '../../src/repositories/projects.js';
import type { TaskRepository } from '../../src/repositories/tasks.js';
import type { UserRepository } from '../../src/repositories/users.js';

/** Task numbers (#28), unique in each project as Postgres requires. */
let taskNumbers = 0;

export interface AssetHarness {
  readonly assets: AssetRepository;
  /** For the projects, tasks and people that assets point at. */
  readonly projects: ProjectRepository;
  readonly tasks: TaskRepository;
  readonly users: UserRepository;
}

/** The contract every asset store passes. `create` returns an empty store for each test. */
export function assetContract(name: string, create: () => Promise<AssetHarness>): void {
  describe(`AssetRepository contract (${name})`, () => {
    let assets: AssetRepository;
    let projects: ProjectRepository;
    let tasks: TaskRepository;
    let users: UserRepository;
    const at = new Date('2026-03-01T09:00:00.000Z');
    let sequence = 0;
    let ada: string;
    let projectId: string;

    beforeEach(async () => {
      ({ assets, projects, tasks, users } = await create());
      ada = await user();
      projectId = await project(ada);
    });

    /** Time-ordered ids, like production's UUIDv7 ones. */
    function nextId(): string {
      sequence += 1;
      return `00000000-0000-7000-8000-${sequence.toString(16).padStart(12, '0')}`;
    }

    function minutes(count: number): Date {
      return new Date(at.getTime() + count * 60_000);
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
      const id = nextId();
      await projects.insert({
        id,
        title: 'Spring launch',
        description: null,
        pitchVideoUrl: null,
        plan: null,
        pageStatus: 'draft',
        pageToken: null,
        pageOpenedAt: null,
        pageClosedAt: null,
        timezone: 'Europe/London',
        status: 'active',
        activatedAt: at,
        completedAt: null,
        cancelledAt: null,
        createdBy,
        createdAt: at,
        updatedAt: at,
        version: 1,
      });
      return id;
    }

    async function task(inProject = projectId): Promise<string> {
      const created: Task = {
        id: nextId(),
        projectId: inProject,
        number: (taskNumbers += 1),
        title: 'Edit the trailer',
        description: null,
        kind: 'work',
        assigneeId: null,
        dueDate: null,
        status: 'todo',
        blockedReason: null,
        doneAt: null,
        priority: 'normal',
        labels: [],
        rank: 'i',
        deliverableKey: null,
        requiresReview: false,
        createdBy: ada,
        createdAt: at,
        updatedAt: at,
        version: 1,
      };
      await tasks.insert(created);
      return created.id;
    }

    /** A ready file, added `addedAt` minutes in. */
    function file(overrides: Partial<Asset> & { addedMinute?: number } = {}): Asset {
      const { addedMinute = 0, ...rest } = overrides;
      const id = rest.id ?? nextId();
      const inProject = rest.projectId ?? projectId;
      return {
        id,
        projectId: inProject,
        scope: 'project',
        applicationId: null,
        kind: 'file',
        status: 'ready',
        title: 'Cover',
        file: {
          name: 'cover.png',
          mediaType: 'image/png',
          size: 2_048,
          key: `projects/${inProject}/assets/${id}`,
        },
        url: null,
        addedBy: ada,
        via: 'web',
        createdAt: at,
        expiresAt: null,
        addedAt: minutes(addedMinute),
        ...rest,
      };
    }

    function pending(overrides: Partial<Asset> = {}): Asset {
      return file({ status: 'pending', expiresAt: minutes(360), addedAt: null, ...overrides });
    }

    function link(overrides: Partial<Asset> & { addedMinute?: number } = {}): Asset {
      const { addedMinute = 0, ...rest } = overrides;
      return {
        id: nextId(),
        projectId,
        scope: 'project',
        applicationId: null,
        kind: 'link',
        status: 'ready',
        title: 'The finished cut',
        file: null,
        url: 'https://youtu.be/abc',
        addedBy: ada,
        via: 'claude_code',
        createdAt: at,
        expiresAt: null,
        addedAt: minutes(addedMinute),
        ...rest,
      };
    }

    async function inserted(...rows: Asset[]): Promise<Asset[]> {
      for (const row of rows) await assets.insert(row);
      return rows;
    }

    const ids = (rows: readonly Asset[]) => rows.map(({ id }) => id);

    it('keeps files and links as they are added', async () => {
      const [upload, cut] = await inserted(pending(), link());
      expect(await assets.get(projectId, upload!.id)).toEqual(upload);
      expect(await assets.get(projectId, cut!.id)).toEqual(cut);
      expect(await assets.get(await project(ada), upload!.id)).toBeNull();
      expect(await assets.get(projectId, nextId())).toBeNull();
    });

    it('saves an upload once completed', async () => {
      const [upload] = await inserted(pending());
      const completed: Asset = {
        ...upload!,
        status: 'ready',
        expiresAt: null,
        addedAt: minutes(5),
      };
      await assets.update(completed);
      expect(await assets.get(projectId, upload!.id)).toEqual(completed);
      await expect(assets.update(pending())).rejects.toThrow(NotFound);
      await expect(
        assets.update({ ...completed, projectId: await project(ada) }),
      ).rejects.toMatchObject({ code: 'asset_not_found' });
    });

    it('finds the ready assets of the project among some ids', async () => {
      const [cover, cut, upload] = await inserted(file(), link(), pending());
      const elsewhere = await project(ada);
      const [theirs] = await inserted(file({ projectId: elsewhere }));
      const found = await assets.getReady(projectId, [cover!.id, cut!.id, upload!.id, theirs!.id]);
      expect(ids(found).sort()).toEqual([cover!.id, cut!.id].sort());
      expect(await assets.getReady(projectId, [])).toEqual([]);
    });

    it('lists the ready assets, the most recently added first, a page at a time', async () => {
      const [first, second, third, fourth] = await inserted(
        file({ addedMinute: 1 }),
        link({ addedMinute: 2 }),
        file({ addedMinute: 3 }),
        // Added at the same time as the third: the higher id comes first.
        link({ addedMinute: 3 }),
        pending(),
      );
      await inserted(file({ projectId: await project(ada) }));

      const all = await assets.list(projectId, { kind: null, before: null, limit: 10 });
      expect(ids(all)).toEqual(ids([fourth!, third!, second!, first!]));
      const page = await assets.list(projectId, { kind: null, before: null, limit: 2 });
      expect(ids(page)).toEqual(ids([fourth!, third!, second!]));
      const next = await assets.list(projectId, {
        kind: null,
        before: { addedAt: third!.addedAt!, id: third!.id },
        limit: 2,
      });
      expect(ids(next)).toEqual(ids([second!, first!]));
      expect(ids(await assets.list(projectId, { kind: 'file', before: null, limit: 10 }))).toEqual(
        ids([third!, first!]),
      );
      expect(ids(await assets.list(projectId, { kind: 'link', before: null, limit: 10 }))).toEqual(
        ids([fourth!, second!]),
      );
    });

    it('counts the bytes a project’s files take, unfinished uploads included', async () => {
      expect(await assets.storageUsed(projectId)).toBe(0);
      const big = 3 * 1024 ** 3;
      await inserted(
        file(),
        pending({ file: { name: 'cut.mp4', mediaType: 'video/mp4', size: big, key: 'big' } }),
        link(),
      );
      await inserted(file({ projectId: await project(ada) }));
      expect(await assets.storageUsed(projectId)).toBe(2_048 + big);
    });

    it('keeps the files sent with applications out of the project’s files and links', async () => {
      const [cover, brief] = await inserted(file({ addedMinute: 1 }), link({ addedMinute: 2 }));
      const [reel, upload] = await inserted(
        file({ scope: 'application', addedMinute: 3 }),
        pending({ scope: 'application' }),
      );
      const other = await project(ada);
      const [elsewhere] = await inserted(file({ projectId: other, scope: 'application' }));

      expect(await assets.get(projectId, reel!.id)).toBeNull();
      expect(await assets.get(projectId, upload!.id)).toBeNull();
      expect(await assets.getReady(projectId, [cover!.id, reel!.id])).toEqual([cover]);
      expect(await assets.list(projectId, { kind: null, before: null, limit: 10 })).toEqual([
        brief,
        cover,
      ]);
      expect(await assets.storageUsed(projectId)).toBe(cover!.file!.size);

      expect(await assets.getApplicationFile(projectId, reel!.id)).toEqual(reel);
      expect(await assets.getApplicationFile(projectId, upload!.id)).toEqual(upload);
      expect(await assets.getApplicationFile(projectId, cover!.id)).toBeNull();
      expect(await assets.getApplicationFile(projectId, elsewhere!.id)).toBeNull();
      expect(await assets.getApplicationFile(other, elsewhere!.id)).toEqual(elsewhere);
    });

    it('attaches assets to tasks, each once, in the order attached', async () => {
      const [cover, cut] = await inserted(file(), link());
      const taskId = await task();
      const attach = (assetId: string, minute: number) =>
        assets.attachToTask({ taskId, assetId, attachedBy: ada, attachedAt: minutes(minute) });

      expect(await attach(cut!.id, 1)).toBe(true);
      expect(await attach(cover!.id, 2)).toBe(true);
      expect(await attach(cut!.id, 3)).toBe(false);
      expect(await assets.taskAttachments(taskId)).toEqual([cut, cover]);
      expect(await assets.taskAttachments(await task())).toEqual([]);

      expect(await assets.detachFromTask(taskId, cut!.id)).toBe(true);
      expect(await assets.detachFromTask(taskId, cut!.id)).toBe(false);
      expect(await assets.taskAttachments(taskId)).toEqual([cover]);
    });

    it('drops attachments with their asset or their task', async () => {
      const [cover, cut] = await inserted(file(), link());
      const [kept, gone] = [await task(), await task()];
      for (const taskId of [kept, gone]) {
        for (const asset of [cover!, cut!]) {
          await assets.attachToTask({
            taskId,
            assetId: asset.id,
            attachedBy: ada,
            attachedAt: at,
          });
        }
      }

      await assets.delete(projectId, cover!.id);
      await tasks.delete(projectId, gone);
      expect(await assets.taskAttachments(kept)).toEqual([cut]);
      expect(await assets.taskAttachments(gone)).toEqual([]);
    });

    it('deletes an asset of the project only, keeping the key of a file to delete', async () => {
      const [cover, cut] = await inserted(file(), link());
      await assets.delete(await project(ada), cover!.id);
      expect(await assets.get(projectId, cover!.id)).toEqual(cover);
      expect(await assets.discardedKeys(10)).toEqual([]);

      await assets.delete(projectId, cover!.id);
      await assets.delete(projectId, cut!.id);
      expect(await assets.get(projectId, cover!.id)).toBeNull();
      expect(await assets.get(projectId, cut!.id)).toBeNull();
      expect(await assets.discardedKeys(10)).toEqual([cover!.file!.key]);
      // Deleting it again changes nothing.
      await assets.delete(projectId, cover!.id);
      expect(await assets.discardedKeys(10)).toEqual([cover!.file!.key]);
    });

    it('removes uploads nobody completed once expired, the oldest first', async () => {
      const [late, early, later] = await inserted(
        pending({ expiresAt: minutes(20) }),
        pending({ expiresAt: minutes(10) }),
        pending({ expiresAt: minutes(30) }),
        file(),
      );
      expect(await assets.deleteExpired(minutes(5), 10)).toEqual([]);

      expect(await assets.deleteExpired(minutes(20), 1)).toEqual([early]);
      expect(await assets.deleteExpired(minutes(20), 10)).toEqual([late]);
      expect(await assets.get(projectId, later!.id)).toEqual(later);
      expect(await assets.discardedKeys(10)).toEqual([early!.file!.key, late!.file!.key]);
    });

    it('keeps the keys of the files of a deleted project', async () => {
      const [cover, upload] = await inserted(file(), pending(), link());
      await projects.delete(projectId);
      expect((await assets.discardedKeys(10)).sort()).toEqual(
        [cover!.file!.key, upload!.file!.key].sort(),
      );
    });

    it('hands out discarded keys the longest gone first until forgotten', async () => {
      const files = await inserted(file(), file(), file());
      for (const asset of files) await assets.delete(projectId, asset.id);
      const keys = files.map((asset) => asset.file!.key);

      expect(await assets.discardedKeys(2)).toEqual(keys.slice(0, 2));
      await assets.forgetDiscarded(keys.slice(0, 2));
      await assets.forgetDiscarded([]);
      expect(await assets.discardedKeys(10)).toEqual(keys.slice(2));
    });
  });
}
