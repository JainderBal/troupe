import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { NotFound } from '../../src/domain/errors.js';
import type { ChecklistItem, OpsDetails } from '../../src/domain/ops.js';
import type { Task } from '../../src/domain/tasks.js';
import type { OpsRepository } from '../../src/repositories/ops.js';
import type { ProjectRepository } from '../../src/repositories/projects.js';
import type { TaskRepository } from '../../src/repositories/tasks.js';
import type { UserRepository } from '../../src/repositories/users.js';

/** Task numbers (#28), unique in each project as Postgres requires. */
let taskNumbers = 0;

export interface OpsHarness {
  readonly ops: OpsRepository;
  /** For the projects, tasks and people that ops details and checklists point at. */
  readonly projects: ProjectRepository;
  readonly tasks: TaskRepository;
  readonly users: UserRepository;
}

/** The contract every ops store passes. `create` returns an empty store for each test. */
export function opsContract(name: string, create: () => Promise<OpsHarness>): void {
  describe(`OpsRepository contract (${name})`, () => {
    let ops: OpsRepository;
    let projects: ProjectRepository;
    let tasks: TaskRepository;
    let users: UserRepository;
    const at = new Date('2026-03-01T09:00:00.000Z');
    const later = new Date('2026-03-01T10:00:00.000Z');
    let sequence = 0;
    let ada: string;
    let grace: string;
    let projectId: string;
    let taskId: string;

    beforeEach(async () => {
      ({ ops, projects, tasks, users } = await create());
      [ada, grace] = [await user(), await user()];
      projectId = await project(ada);
      taskId = await task(projectId);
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

    async function task(inProject: string): Promise<string> {
      const created: Task = {
        id: nextId(),
        projectId: inProject,
        number: (taskNumbers += 1),
        title: 'Book the venue',
        description: null,
        kind: 'ops',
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

    function details(overrides: Partial<OpsDetails> = {}): OpsDetails {
      return {
        taskId,
        projectId,
        category: 'venue',
        vendor: {
          name: 'The Old Mill',
          email: 'bookings@oldmill.example',
          phone: '+44 20 7946 0958',
          url: 'https://oldmill.example/book',
        },
        budgetNote: 'Up to £800.\nShared through costs.',
        updatedBy: ada,
        updatedAt: at,
        ...overrides,
      };
    }

    function item(overrides: Partial<ChecklistItem> = {}): ChecklistItem {
      return {
        id: nextId(),
        projectId,
        taskId,
        text: 'Call three venues',
        done: false,
        doneBy: null,
        doneAt: null,
        assigneeId: null,
        rank: 'i',
        createdBy: ada,
        createdAt: at,
        updatedAt: at,
        version: 1,
        ...overrides,
      };
    }

    async function insert(...items: ChecklistItem[]): Promise<void> {
      for (const each of items) await ops.insertItem(each);
    }

    async function notFound(work: Promise<unknown>): Promise<void> {
      const error = await work.then(
        () => null,
        (failure: unknown) => failure,
      );
      expect(error).toBeInstanceOf(NotFound);
      expect((error as NotFound).code).toBe('checklist_item_not_found');
    }

    it("sets a task's details, replaces them, and finds them only in its own project", async () => {
      expect(await ops.getDetails(projectId, taskId)).toBeNull();

      await ops.saveDetails(details());
      expect(await ops.getDetails(projectId, taskId)).toEqual(details());
      expect(await ops.getDetails(await project(ada), taskId)).toBeNull();

      const replaced = details({
        category: null,
        vendor: null,
        budgetNote: null,
        updatedBy: grace,
        updatedAt: later,
      });
      await ops.saveDetails(replaced);
      expect(await ops.getDetails(projectId, taskId)).toEqual(replaced);
    });

    it('keeps a vendor with only some details', async () => {
      const vendor = { name: null, email: null, phone: '555-0104 x12', url: null };
      await ops.saveDetails(details({ vendor }));
      expect((await ops.getDetails(projectId, taskId))?.vendor).toEqual(vendor);
    });

    it("lists a checklist in rank order, byte by byte, ties by id, and only its task's", async () => {
      const [last, first, tied, tiedAfter] = [
        item({ rank: 'z1' }),
        item({ rank: '0z' }),
        item({ rank: 'i' }),
        item({ rank: 'i' }),
      ];
      await insert(tiedAfter, last, tied, first);
      await insert(item({ taskId: await task(projectId) }));

      const listed = await ops.listItems(projectId, taskId);
      expect(listed.map(({ id }) => id)).toEqual([first.id, tied.id, tiedAfter.id, last.id]);
      expect(listed[0]).toEqual(first);
      expect(await ops.listItems(await project(ada), taskId)).toEqual([]);
    });

    it('keeps who checked an item off, and when', async () => {
      const done = item({ done: true, doneBy: grace, doneAt: later, assigneeId: grace });
      await insert(done);
      expect(await ops.listItems(projectId, taskId)).toEqual([done]);
    });

    it('changes and deletes an item only in its own task and project', async () => {
      const original = item();
      await insert(original);
      const changed = {
        ...original,
        text: 'Call two venues',
        done: true,
        doneBy: grace,
        doneAt: later,
        assigneeId: grace,
        rank: 'c',
        updatedAt: later,
        version: 2,
      };

      await ops.updateItem(changed);
      expect(await ops.listItems(projectId, taskId)).toEqual([changed]);

      const otherTask = await task(projectId);
      await notFound(ops.updateItem({ ...changed, taskId: otherTask }));
      await notFound(ops.updateItem({ ...changed, projectId: await project(ada) }));
      await notFound(ops.updateItem(item()));
      await notFound(ops.deleteItem(projectId, otherTask, original.id));
      await notFound(ops.deleteItem(projectId, taskId, nextId()));

      await ops.deleteItem(projectId, taskId, original.id);
      expect(await ops.listItems(projectId, taskId)).toEqual([]);
    });

    it("unassigns one person's items in one project, as new versions", async () => {
      const secondTask = await task(projectId);
      const elsewhere = await project(ada);
      const elsewhereTask = await task(elsewhere);
      const [late, early, onSecond, theirs, otherProject] = [
        item({ assigneeId: grace, rank: 'r' }),
        item({ assigneeId: grace, rank: 'b' }),
        item({ assigneeId: grace, taskId: secondTask }),
        item({ assigneeId: ada }),
        item({ assigneeId: grace, projectId: elsewhere, taskId: elsewhereTask }),
      ];
      await insert(onSecond, late, theirs, early, otherProject);

      const unassigned = await ops.unassignItems(projectId, grace, later);
      const cleared = { assigneeId: null, updatedAt: later, version: 2 };
      expect(unassigned).toEqual([
        { ...early, ...cleared },
        { ...late, ...cleared },
        { ...onSecond, ...cleared },
      ]);
      expect(await ops.listItems(projectId, taskId)).toEqual([
        { ...early, ...cleared },
        theirs,
        { ...late, ...cleared },
      ]);
      expect(await ops.listItems(elsewhere, elsewhereTask)).toEqual([otherProject]);
      expect(await ops.unassignItems(projectId, grace, later)).toEqual([]);
    });

    it('lets details and checklists go with their task, and with their project', async () => {
      const kept = await task(projectId);
      await ops.saveDetails(details());
      await ops.saveDetails(details({ taskId: kept }));
      await insert(item(), item({ taskId: kept }));

      await tasks.delete(projectId, taskId);
      expect(await ops.getDetails(projectId, taskId)).toBeNull();
      expect(await ops.listItems(projectId, taskId)).toEqual([]);
      expect(await ops.getDetails(projectId, kept)).not.toBeNull();
      expect(await ops.listItems(projectId, kept)).toHaveLength(1);

      await projects.delete(projectId);
      expect(await ops.getDetails(projectId, kept)).toBeNull();
      expect(await ops.listItems(projectId, kept)).toEqual([]);
    });
  });
}
