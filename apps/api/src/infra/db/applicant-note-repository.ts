import { and, desc, eq, type SQL, sql } from 'drizzle-orm';
import type { ApplicantNote } from '../../domain/applicant-notes.js';
import type {
  ApplicantNoteQuery,
  ApplicantNoteRepository,
} from '../../repositories/applicant-notes.js';
import { applicantNotes } from './schema/applications.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

export class PostgresApplicantNoteRepository implements ApplicantNoteRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insert(note: ApplicantNote): Promise<void> {
    await this.#uow.executor().insert(applicantNotes).values(note);
  }

  list(applicationId: string, query: ApplicantNoteQuery): Promise<ApplicantNote[]> {
    const { before, limit } = query;
    const conditions: SQL[] = [eq(applicantNotes.applicationId, applicationId)];
    if (before !== null) {
      conditions.push(
        sql`(${applicantNotes.createdAt}, ${applicantNotes.id}) < (${before.createdAt.toISOString()}::timestamptz, ${before.id}::uuid)`,
      );
    }
    return this.#uow
      .executor()
      .select()
      .from(applicantNotes)
      .where(and(...conditions))
      .orderBy(desc(applicantNotes.createdAt), desc(applicantNotes.id))
      .limit(limit + 1);
  }
}
