import { isUuid } from '../domain/ids.js';
import { type Note, parseNoteBody } from '../domain/notes.js';
import { type Page, pageRequest, timeCursor, timePosition, toPage } from '../domain/pagination.js';
import type { Actor, User } from '../domain/users.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { Logger } from '../ports/logger.js';
import type { NoteRepository } from '../repositories/notes.js';
import { type TaskRepository, taskNotFound } from '../repositories/tasks.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { UserRepository } from '../repositories/users.js';
import { assertAllowed, type Authz } from './authz.js';
import type { EventRecorder } from './events.js';

export interface NoteServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly authz: Authz;
  readonly notes: NoteRepository;
  readonly tasks: TaskRepository;
  readonly users: UserRepository;
  readonly events: EventRecorder;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  readonly logger: Logger;
}

/** A note and its author; null for an account that no longer exists. */
export interface NoteView {
  readonly note: Note;
  readonly author: User | null;
}

export interface NoteInput {
  /** Markdown. */
  readonly body: string;
}

export interface NotesInput {
  readonly limit?: number;
  readonly cursor?: string | null;
}

/**
 * Notes on tasks (#29): what someone, or their Claude Code, leaves for the next person on the
 * task. Every member adds them and reads them, through the web app or their own Claude Code.
 */
export class NoteService {
  readonly #deps: NoteServiceDeps;

  constructor(deps: NoteServiceDeps) {
    this.#deps = deps;
  }

  /**
   * Adds a note to a task, as its author wrote it.
   *
   * @throws NotFound `task_not_found`
   * @throws Validation `note_invalid`
   * @throws InvalidState `project_done`
   */
  async add(actor: Actor, projectId: string, taskId: string, input: NoteInput): Promise<NoteView> {
    const body = parseNoteBody(input.body);
    const { unitOfWork, authz, notes, users, events, ids, clock, logger } = this.#deps;
    const note = await unitOfWork.run(async () => {
      const access = await authz.access(actor, projectId, { forUpdate: true });
      const task = await this.#task(projectId, taskId);
      assertAllowed(actor, access, 'note.add');
      const added: Note = {
        id: ids.next(),
        projectId,
        taskId: task.id,
        authorId: actor.userId,
        body,
        via: actor.via,
        createdAt: clock.now(),
      };
      await notes.insert(added);
      await events.record({
        type: 'note.added',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: { noteId: added.id, taskId: task.id, title: task.title },
      });
      return added;
    });
    logger.info({ projectId, taskId, noteId: note.id }, 'note added');
    return { note, author: await users.get(actor.userId) };
  }

  /**
   * A page of a task's notes, newest first.
   *
   * @throws NotFound `task_not_found`
   * @throws Validation `invalid_cursor`
   */
  async list(
    actor: Actor,
    projectId: string,
    taskId: string,
    input: NotesInput = {},
  ): Promise<Page<NoteView>> {
    const { authz, notes, users } = this.#deps;
    await authz.require(actor, projectId, 'workspace.read');
    const task = await this.#task(projectId, taskId);
    const page = pageRequest(input);
    const rows = await notes.list(projectId, task.id, {
      before: page.after === null ? null : timePosition(page.after),
      limit: page.limit,
    });
    const listed = toPage(rows, page.limit, timeCursor);
    const authorIds = [...new Set(listed.items.map(({ authorId }) => authorId))];
    const authors = authorIds.length === 0 ? [] : await users.getMany(authorIds);
    const byId = new Map(authors.map((user) => [user.id, user]));
    return {
      ...listed,
      items: listed.items.map((note) => ({ note, author: byId.get(note.authorId) ?? null })),
    };
  }

  async #task(projectId: string, taskId: string) {
    const task = isUuid(taskId) ? await this.#deps.tasks.get(projectId, taskId) : null;
    if (task === null) throw taskNotFound();
    return task;
  }
}
