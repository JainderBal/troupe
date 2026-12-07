import type { Agreement } from '../domain/agreements.js';
import { Conflict } from '../domain/errors.js';

export interface AgreementsQuery {
  /** Only versions below this one (lists run newest first). */
  readonly before: number | null;
  readonly limit: number;
}

/**
 * Agreements with their deliverables, split and acceptances (#17). They are only ever added:
 * nothing changes one, and only deleting its project removes it.
 */
export interface AgreementRepository {
  /**
   * Stores a new version. Only inside `uow.run`.
   *
   * @throws Conflict `agreement_version_taken` when the version exists, or `agreement_exists`
   *   when the proposal already made one
   */
  insert(agreement: Agreement): Promise<void>;
  get(projectId: string, version: number): Promise<Agreement | null>;
  /** The latest version; null before the first. */
  current(projectId: string): Promise<Agreement | null>;
  /** The version in force at `time`: the latest one that had taken effect by then. */
  at(projectId: string, time: Date): Promise<Agreement | null>;
  /** Newest first, up to `limit + 1`. */
  list(projectId: string, query: AgreementsQuery): Promise<Agreement[]>;
}

export function agreementVersionTaken(): Conflict {
  return new Conflict('agreement_version_taken', 'That version of the agreement already exists.');
}

export function agreementExists(): Conflict {
  return new Conflict('agreement_exists', 'These terms already made an agreement.');
}
