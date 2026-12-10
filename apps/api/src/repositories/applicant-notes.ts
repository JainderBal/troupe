import type { ApplicantNote } from '../domain/applicant-notes.js';
import type { TimePosition } from '../domain/pagination.js';

export interface ApplicantNoteQuery {
  readonly before: TimePosition | null;
  readonly limit: number;
}

/** Notes on applicants (#96): added, never changed, going with their application. */
export interface ApplicantNoteRepository {
  insert(note: ApplicantNote): Promise<void>;
  /**
   * An application's notes, newest first (ties by id, highest first), from just before `before`,
   * up to `limit + 1`.
   */
  list(applicationId: string, query: ApplicantNoteQuery): Promise<ApplicantNote[]>;
}
