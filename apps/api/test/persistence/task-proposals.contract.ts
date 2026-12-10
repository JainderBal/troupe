import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Note } from '../../src/domain/notes.js';
import type { Project } from '../../src/domain/projects.js';
import type { TaskProposal } from '../../src/domain/task-proposals.js';
import type { Task } from '../../src/domain/tasks.js';
import type { NoteRepository } from '../../src/repositories/notes.js';
import type { ProjectRepository } from '../../src/repositories/projects.js';
import type { TaskProposalRepository } from '../../src/repositories/task-proposals.js';
import type { TaskRepository } from '../../src/repositories/tasks.js';
import type { UserRepository } from '../../src/repositories/users.js';

export interface TaskProposalHarness {
  readonly proposals: TaskProposalRepository;
  readonly notes: NoteRepository;
  /** For the projects, tasks and people they point at. */
  readonly projects: ProjectRepository;
  readonly tasks: TaskRepository;
  readonly users: UserRepository;
}

function ids(rows: readonly { readonly id: string }[]): string[] {
  return rows.map((row) => row.id);
}

/** The contract every store of task proposals and notes (#29) passes, each test on an empty one. */
export function taskProposalContract(
  name: string,
  create: () => Promise<TaskProposalHarness>,
): void {
  describe(`TaskProposalRepository and NoteRepository contract (${name})`, () => {
    let harness: TaskProposalHarness;
    let ada: string;
    let projectId: string;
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

    async function project(): Promise<string> {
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
        timezone: 'UTC',
        status: 'active',
        activatedAt: at,
        completedAt: null,
        cancelledAt: null,
        createdBy: ada,
        createdAt: at,
        updatedAt: at,
        version: 1,
      };
      await harness.projects.insert(created);
      return created.id;
    }

    async function task(inProject = projectId): Promise<Task> {
      const created: Task = {
        id: nextId(),
        projectId: inProject,
        number: await harness.tasks.nextNumber(inProject),
        title: 'Cut the trailer',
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
      await harness.tasks.insert(created);
      return created;
    }

    function proposal(overrides: Partial<TaskProposal> = {}): TaskProposal {
      return {
        id: nextId(),
        projectId,
        title: 'Cut the trailer',
        description: 'Ninety seconds, vertical.',
        kind: 'work',
        suggestedAssigneeId: ada,
        dueDate: '2026-03-09',
        sourceMessageIds: [randomUUID(), randomUUID()],
        status: 'pending',
        proposedBy: ada,
        via: 'claude_code',
        createdAt: at,
        decidedBy: null,
        decidedAt: null,
        taskId: null,
        rejectReason: null,
        version: 1,
        ...overrides,
      };
    }

    function note(taskId: string, overrides: Partial<Note> = {}): Note {
      return {
        id: nextId(),
        projectId,
        taskId,
        authorId: ada,
        body: 'Exported at **4K**, 24 fps.',
        via: 'claude_code',
        createdAt: at,
        ...overrides,
      };
    }

    beforeEach(async () => {
      harness = await create();
      ada = randomUUID();
      await harness.users.provision({
        id: ada,
        clerkUserId: `user_${ada}`,
        email: null,
        emailVerified: false,
        displayName: 'Ada',
        avatarUrl: null,
        timezone: 'UTC',
        clerkUpdatedAt: null,
        createdAt: at,
      });
      projectId = await project();
    });

    describe('proposals', () => {
      it('stores a proposal whole, and finds it only in its own project', async () => {
        const stored = proposal();
        await harness.proposals.insert(stored);

        expect(await harness.proposals.get(projectId, stored.id)).toEqual(stored);
        expect(await harness.proposals.get(await project(), stored.id)).toBeNull();
        expect(await harness.proposals.get(projectId, randomUUID())).toBeNull();
      });

      it('saves a decision, and refuses one for a proposal not in the project', async () => {
        const stored = proposal();
        await harness.proposals.insert(stored);
        const made = await task();
        const accepted: TaskProposal = {
          ...stored,
          status: 'accepted',
          decidedBy: ada,
          decidedAt: minutes(5),
          taskId: made.id,
          version: 2,
        };
        await harness.proposals.update(accepted);
        expect(await harness.proposals.get(projectId, stored.id)).toEqual(accepted);

        await expect(
          harness.proposals.update({ ...accepted, projectId: await project() }),
        ).rejects.toMatchObject({ code: 'task_proposal_not_found' });
      });

      it('lists newest first, in one state when asked, in pages', async () => {
        const first = proposal({ createdAt: minutes(1) });
        const tieLow = proposal({ createdAt: minutes(2) });
        const tieHigh = proposal({ createdAt: minutes(2) });
        const rejected = proposal({
          createdAt: minutes(3),
          status: 'rejected',
          decidedBy: ada,
          decidedAt: minutes(4),
          rejectReason: 'We have it',
        });
        const elsewhere = proposal({ projectId: await project(), createdAt: minutes(9) });
        for (const row of [tieLow, first, rejected, tieHigh, elsewhere]) {
          await harness.proposals.insert(row);
        }

        const all = { status: null, before: null, limit: 10 };
        expect(ids(await harness.proposals.list(projectId, all))).toEqual([
          rejected.id,
          tieHigh.id,
          tieLow.id,
          first.id,
        ]);
        expect(ids(await harness.proposals.list(projectId, { ...all, status: 'pending' }))).toEqual(
          [tieHigh.id, tieLow.id, first.id],
        );
        // Pages hold `limit + 1`, so the caller knows there is more.
        expect(
          ids(
            await harness.proposals.list(projectId, { status: 'pending', before: null, limit: 1 }),
          ),
        ).toEqual([tieHigh.id, tieLow.id]);
        expect(
          ids(
            await harness.proposals.list(projectId, {
              status: 'pending',
              before: { createdAt: tieHigh.createdAt, id: tieHigh.id },
              limit: 5,
            }),
          ),
        ).toEqual([tieLow.id, first.id]);
        // What waits for a decision, in this project only.
        expect(await harness.proposals.countPending(projectId)).toBe(3);
        expect(await harness.proposals.countPending(await project())).toBe(0);
      });

      it('lets go of a deleted task, and goes with its project', async () => {
        const made = await task();
        const accepted = proposal({
          status: 'accepted',
          decidedBy: ada,
          decidedAt: minutes(1),
          taskId: made.id,
        });
        await harness.proposals.insert(accepted);

        await harness.tasks.delete(projectId, made.id);
        expect(await harness.proposals.get(projectId, accepted.id)).toEqual({
          ...accepted,
          taskId: null,
        });

        await harness.projects.delete(projectId);
        expect(await harness.proposals.get(projectId, accepted.id)).toBeNull();
      });
    });

    describe('notes', () => {
      it("lists a task's notes newest first, in pages, and only that task's", async () => {
        const trailer = await task();
        const teaser = await task();
        const first = note(trailer.id, { createdAt: minutes(1) });
        const tieLow = note(trailer.id, { createdAt: minutes(2), via: 'web' });
        const tieHigh = note(trailer.id, { createdAt: minutes(2) });
        const other = note(teaser.id, { createdAt: minutes(3) });
        for (const row of [tieLow, first, other, tieHigh]) await harness.notes.insert(row);

        const page = await harness.notes.list(projectId, trailer.id, { before: null, limit: 10 });
        expect(page).toEqual([tieHigh, tieLow, first]);
        expect(
          ids(await harness.notes.list(projectId, trailer.id, { before: null, limit: 1 })),
        ).toEqual([tieHigh.id, tieLow.id]);
        expect(
          ids(
            await harness.notes.list(projectId, trailer.id, {
              before: { createdAt: tieLow.createdAt, id: tieLow.id },
              limit: 10,
            }),
          ),
        ).toEqual([first.id]);
        expect(
          await harness.notes.list(await project(), trailer.id, { before: null, limit: 10 }),
        ).toEqual([]);
      });

      it('go with their task, and with their project', async () => {
        const trailer = await task();
        const teaser = await task();
        await harness.notes.insert(note(trailer.id));
        const kept = note(teaser.id);
        await harness.notes.insert(kept);

        await harness.tasks.delete(projectId, trailer.id);
        const all = { before: null, limit: 10 };
        expect(await harness.notes.list(projectId, trailer.id, all)).toEqual([]);
        expect(await harness.notes.list(projectId, teaser.id, all)).toEqual([kept]);

        await harness.projects.delete(projectId);
        expect(await harness.notes.list(projectId, teaser.id, all)).toEqual([]);
      });
    });
  });
}
