import type { PageVisitCount } from '../domain/public-pages.js';

/** A visit to a project's page (#92), to be counted. */
export interface PageVisit {
  readonly projectId: string;
  /** The current member whose `?ref=` the visitor came with; null for nobody's. */
  readonly memberId: string | null;
  /**
   * Who visited, as a keyed hash of their address and browser under the day's salt: enough to
   * count them once an hour, never enough to find them again once the salt is gone.
   */
  readonly visitorKey: string;
  /** The day in the project's time zone, `YYYY-MM-DD`, that the visit counts on. */
  readonly day: string;
  readonly at: Date;
}

/**
 * Visits to project pages (#92): a count per project, day and member, and the visitors counted
 * lately, as keys, so each is counted once an hour. Visitors are kept only until purged, and the
 * salts their keys are made with only for their day.
 */
export interface PageVisitRepository {
  /**
   * Counts the visit, unless the same visitor was counted on the page after `since`. Of two visits
   * at once from one visitor, one counts.
   *
   * @returns whether the visit was counted
   */
  count(visit: PageVisit, since: Date): Promise<boolean>;
  /**
   * The project's counts from `since` (`YYYY-MM-DD`) on: the newest day first, and within a day
   * nobody's first, then by member id.
   */
  list(projectId: string, since: string): Promise<PageVisitCount[]>;
  /** Every visit a member's link brought to the project's page, all days together (#52). */
  memberTotal(projectId: string, memberId: string): Promise<number>;
  /**
   * The salt that visitor keys are made with on `day` (UTC): `candidate` when the day has none
   * yet, else the one it has, so every instance of the API makes the same keys.
   */
  salt(day: string, candidate: string): Promise<string>;
  /** Forgets the visitors last counted before `before`. @returns how many */
  purgeVisitors(before: Date): Promise<number>;
  /** Deletes the salts of the days before `day`, so their keys can't be made again. @returns how many */
  purgeSalts(day: string): Promise<number>;
}

/** Newest day first; within a day nobody's first, then by member id, as Postgres sorts uuids. */
export function inVisitOrder(a: PageVisitCount, b: PageVisitCount): number {
  if (a.day !== b.day) return a.day < b.day ? 1 : -1;
  if (a.memberId === b.memberId) return 0;
  if (a.memberId === null) return -1;
  if (b.memberId === null) return 1;
  return a.memberId < b.memberId ? -1 : 1;
}
