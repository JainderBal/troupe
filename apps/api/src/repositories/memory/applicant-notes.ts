import type { ApplicantNote } from '../../domain/applicant-notes.js';
import type { ApplicantNoteQuery, ApplicantNoteRepository } from '../applicant-notes.js';
import { newestNotesFirst } from '../notes.js';
import { olderThan } from './notes.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

export const APPLICANT_NOTES = 'applicant_notes';

export class MemoryApplicantNoteRepository implements ApplicantNoteRepository {
  readonly #rows: MemoryTable<ApplicantNote>;

  constructor(store: MemoryStore) {
    this.#rows = new MemoryTable(store, APPLICANT_NOTES);
  }

  insert(note: ApplicantNote): Promise<void> {
    this.#rows.insert(note);
    return Promise.resolve();
  }

  list(applicationId: string, query: ApplicantNoteQuery): Promise<ApplicantNote[]> {
    const { before, limit } = query;
    return Promise.resolve(
      this.#rows
        .all()
        .filter(
          (note) =>
            note.applicationId === applicationId && (before === null || olderThan(note, before)),
        )
        .sort(newestNotesFirst)
        .slice(0, limit + 1),
    );
  }
}
