import { type Activity, matchesType } from '../../domain/activity.js';
import { canSee } from '../../domain/events.js';
import type { ActivityPosition, ActivityQuery, ActivityRepository } from '../activity.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

/** Newest first; ties by id, highest first, as Postgres orders them. */
function newestFirst(a: Activity, b: Activity): number {
  return b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}

function olderThan(activity: Activity, position: ActivityPosition): boolean {
  const time = activity.createdAt.getTime() - position.createdAt.getTime();
  return time < 0 || (time === 0 && activity.id < position.id);
}

export class MemoryActivityRepository implements ActivityRepository {
  readonly #rows: MemoryTable<Activity>;

  constructor(store: MemoryStore) {
    this.#rows = new MemoryTable(store, 'activities');
  }

  insert(activity: Activity): Promise<boolean> {
    if (this.#rows.get(activity.id) !== null) return Promise.resolve(false);
    this.#rows.insert(activity);
    return Promise.resolve(true);
  }

  list(projectId: string, query: ActivityQuery): Promise<Activity[]> {
    const { viewer, type, actorId, before, limit } = query;
    return Promise.resolve(
      this.#rows
        .all()
        .filter(
          (row) =>
            row.projectId === projectId &&
            canSee(row, viewer) &&
            (type === null || matchesType(row.type, type)) &&
            (actorId === null || row.actorId === actorId) &&
            (before === null || olderThan(row, before)),
        )
        .sort(newestFirst)
        .slice(0, limit + 1),
    );
  }
}
