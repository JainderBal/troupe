import type { Note } from '../../domain/notes.js';
import type { TimePosition } from '../../domain/pagination.js';
import { newestNotesFirst, type NoteQuery, type NoteRepository } from '../notes.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

export const NOTES = 'task_notes';

/** Whether a note comes after `position` newest first: older, or as old with a lower id. */
export function olderThan(note: Pick<Note, 'createdAt' | 'id'>, position: TimePosition): boolean {
  const time = note.createdAt.getTime() - position.createdAt.getTime();
  return time < 0 || (time === 0 && note.id < position.id);
}

export class MemoryNoteRepository implements NoteRepository {
  readonly #rows: MemoryTable<Note>;

  constructor(store: MemoryStore) {
    this.#rows = new MemoryTable(store, NOTES);
  }

  insert(note: Note): Promise<void> {
    this.#rows.insert(note);
    return Promise.resolve();
  }

  list(projectId: string, taskId: string, query: NoteQuery): Promise<Note[]> {
    const { before, limit } = query;
    return Promise.resolve(
      this.#rows
        .all()
        .filter(
          (note) =>
            note.projectId === projectId &&
            note.taskId === taskId &&
            (before === null || olderThan(note, before)),
        )
        .sort(newestNotesFirst)
        .slice(0, limit + 1),
    );
  }
}
