import type { Note } from '../domain/notes.js';
import type { TimePosition } from '../domain/pagination.js';

export interface NoteQuery {
  readonly before: TimePosition | null;
  readonly limit: number;
}

/** Notes on tasks (#29): added, never changed, going with their task. */
export interface NoteRepository {
  insert(note: Note): Promise<void>;
  /**
   * A task's notes, newest first (ties by id, highest first), from just before `before`, up to
   * `limit + 1`.
   */
  list(projectId: string, taskId: string, query: NoteQuery): Promise<Note[]>;
}

/** Newest first; ties by id, highest first, as Postgres orders them: a task's notes or others. */
export function newestNotesFirst(
  a: Pick<Note, 'createdAt' | 'id'>,
  b: Pick<Note, 'createdAt' | 'id'>,
): number {
  return b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}
