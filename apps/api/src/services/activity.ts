import { type Activity, activityFrom, TYPE_FILTER } from '../domain/activity.js';
import { Validation } from '../domain/errors.js';
import type { DomainEvent } from '../domain/events.js';
import { isUuid } from '../domain/ids.js';
import {
  type CursorValue,
  invalidCursor,
  type Page,
  pageRequest,
  toPage,
} from '../domain/pagination.js';
import type { Actor, User } from '../domain/users.js';
import type { ActivityPosition, ActivityRepository } from '../repositories/activity.js';
import type { ProjectRepository } from '../repositories/projects.js';
import type { UserRepository } from '../repositories/users.js';
import type { Authz } from './authz.js';

export interface ActivityServiceDeps {
  readonly activities: ActivityRepository;
  readonly projects: ProjectRepository;
  readonly users: UserRepository;
  readonly authz: Authz;
}

/** What recording an event did: added it, found it there already, or had nowhere to put it. */
export type RecordOutcome = 'recorded' | 'duplicate' | 'skipped';

export interface ActivityInput {
  /** A whole type (`terms.proposed`), or a subject (`terms`) for every type of it. */
  readonly type?: string | null;
  readonly actorId?: string | null;
  readonly limit?: number;
  readonly cursor?: string | null;
}

/** An entry with the person who acted, to name them by. */
export interface ActivityView {
  readonly activity: Activity;
  /** Null only for an account that no longer exists; a deleted one is named "Deleted user". */
  readonly actor: User | null;
}

function positionOf(values: readonly CursorValue[]): ActivityPosition {
  const [time, id] = values;
  if (values.length !== 2 || typeof time !== 'string' || typeof id !== 'string' || !isUuid(id)) {
    throw invalidCursor();
  }
  const createdAt = new Date(time);
  if (Number.isNaN(createdAt.getTime()) || createdAt.toISOString() !== time) throw invalidCursor();
  return { createdAt, id };
}

function invalidFilter(path: 'type' | 'actorId', message: string): Validation {
  return new Validation('invalid_filter', 'The filter is not valid.', [{ path, message }]);
}

/**
 * Each project's activity feed (#18). The activity consumer records every project event in it;
 * members read the entries they were among the audience of, so an owners-only or private event
 * never shows to anyone else.
 */
export class ActivityService {
  readonly #deps: ActivityServiceDeps;

  constructor(deps: ActivityServiceDeps) {
    this.#deps = deps;
  }

  /**
   * Adds an event to its project's feed, once however often it is delivered. Runs in the
   * consumer's unit of work. An event outside any project, or of a project deleted since, has no
   * feed to go to; an unlisted one (`UNLISTED_TYPES`) is left out.
   */
  async record(event: DomainEvent): Promise<RecordOutcome> {
    const activity = activityFrom(event);
    if (activity === null || (await this.#deps.projects.get(activity.projectId)) === null) {
      return 'skipped';
    }
    return (await this.#deps.activities.insert(activity)) ? 'recorded' : 'duplicate';
  }

  /**
   * A page of the entries the actor may see, newest first, optionally of one type or subject, or
   * by one person. Agents may read it too.
   *
   * @throws Validation `invalid_filter` or `invalid_cursor`
   */
  async list(
    actor: Actor,
    projectId: string,
    input: ActivityInput = {},
  ): Promise<Page<ActivityView>> {
    const type = input.type ?? null;
    const actorId = input.actorId ?? null;
    if (type !== null && !TYPE_FILTER.test(type)) {
      throw invalidFilter('type', 'Use a type such as terms.proposed, or a subject such as terms.');
    }
    if (actorId !== null && !isUuid(actorId)) {
      throw invalidFilter('actorId', 'Use the id of a person.');
    }
    const { membership } = await this.#deps.authz.require(actor, projectId, 'project.read');
    const page = pageRequest(input);
    const rows = await this.#deps.activities.list(projectId, {
      viewer: { userId: actor.userId, membership: membership.role },
      type,
      actorId,
      before: page.after === null ? null : positionOf(page.after),
      limit: page.limit,
    });
    const users = await this.#deps.users.getMany(rows.map((row) => row.actorId));
    const byId = new Map(users.map((user) => [user.id, user]));
    return toPage(
      rows.map((activity) => ({ activity, actor: byId.get(activity.actorId) ?? null })),
      page.limit,
      ({ activity }) => [activity.createdAt.toISOString(), activity.id],
    );
  }
}
