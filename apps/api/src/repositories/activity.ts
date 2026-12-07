import type { Activity, ActivityFilters } from '../domain/activity.js';
import type { Viewer } from '../domain/events.js';

/** Where a page of a feed resumes: after the entry with this time and id. */
export interface ActivityPosition {
  readonly createdAt: Date;
  readonly id: string;
}

export interface ActivityQuery extends ActivityFilters {
  /** Only the entries this person may see, as `canSee` decides. */
  readonly viewer: Viewer;
  readonly before: ActivityPosition | null;
  readonly limit: number;
}

/** Each project's activity feed (#18). The activity consumer writes it; members read it. */
export interface ActivityRepository {
  /**
   * Adds an entry. Returns false, and adds nothing, when the entry for its event is there
   * already: the event was delivered before.
   */
  insert(activity: Activity): Promise<boolean>;
  /**
   * The entries of a project the viewer may see, newest first (ties by id, highest first), up
   * to `limit + 1`.
   */
  list(projectId: string, query: ActivityQuery): Promise<Activity[]>;
}
