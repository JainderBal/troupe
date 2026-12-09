import { and, desc, eq, type SQL, sql } from 'drizzle-orm';
import type { Note } from '../../domain/notes.js';
import type { NoteQuery, NoteRepository } from '../../repositories/notes.js';
import { taskNotes } from './schema/task-proposals.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

export class PostgresNoteRepository implements NoteRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insert(note: Note): Promise<void> {
    await this.#uow.executor().insert(taskNotes).values(note);
  }

  list(projectId: string, taskId: string, query: NoteQuery): Promise<Note[]> {
    const { before, limit } = query;
    const conditions: SQL[] = [eq(taskNotes.projectId, projectId), eq(taskNotes.taskId, taskId)];
    if (before !== null) {
      conditions.push(
        sql`(${taskNotes.createdAt}, ${taskNotes.id}) < (${before.createdAt.toISOString()}::timestamptz, ${before.id}::uuid)`,
      );
    }
    return this.#uow
      .executor()
      .select()
      .from(taskNotes)
      .where(and(...conditions))
      .orderBy(desc(taskNotes.createdAt), desc(taskNotes.id))
      .limit(limit + 1);
  }
}
