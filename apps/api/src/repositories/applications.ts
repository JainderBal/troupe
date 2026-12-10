import type { Application, ApplicationStatus } from '../domain/applications.js';
import type { TimePosition } from '../domain/pagination.js';

export interface ApplicationQuery {
  /** One role's applications, or every role's. */
  readonly roleId: string | null;
  /** Those in one status, or in any. */
  readonly status: ApplicationStatus | null;
  /** Where a page resumes: after the application made then. */
  readonly before: TimePosition | null;
  readonly limit: number;
}

export interface ApplicantQuery {
  readonly before: TimePosition | null;
  readonly limit: number;
}

/** Newest first; ties by id, highest first. */
export function inApplicationOrder(
  a: Pick<Application, 'createdAt' | 'id'>,
  b: Pick<Application, 'createdAt' | 'id'>,
): number {
  return b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}

/**
 * Applications to a project's roles (#93). They go with their project. Their files are assets of
 * the `application` scope (`AssetRepository`).
 */
export interface ApplicationRepository {
  /**
   * @throws Conflict `application_exists` when the applicant has an open application to the
   *   project already
   */
  insert(application: Application): Promise<void>;
  get(id: string): Promise<Application | null>;
  /**
   * Saves a change to an application.
   *
   * @throws NotFound `application_not_found` when it is no longer there
   */
  update(application: Application): Promise<void>;
  /** The applicant's open application to the project, if they have one. */
  openOf(projectId: string, applicantId: string): Promise<Application | null>;
  /** The project's applications, newest first, from just before `before`, up to `limit + 1`. */
  list(projectId: string, query: ApplicationQuery): Promise<Application[]>;
  /** The applicant's own, to every project, likewise. */
  listOf(applicantId: string, query: ApplicantQuery): Promise<Application[]>;
  /** When the person applied after `since`, across projects, withdrawn applications included. */
  appliedSince(applicantId: string, since: Date): Promise<Date[]>;
  /** Whether `ownerId` owns a project, now, that `applicantId` has an open application to. */
  reviewing(ownerId: string, applicantId: string): Promise<boolean>;
  /** How many applications a member's link brought, whatever became of them (#52). */
  countReferred(membershipId: string): Promise<number>;
  /**
   * Deletes the applications decided (accepted, declined or withdrawn) before `before`, with the
   * owners' notes on them and their files, and returns how many (#58).
   */
  purgeDecidedBefore(before: Date): Promise<number>;
}
