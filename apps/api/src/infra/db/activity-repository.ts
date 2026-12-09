import { and, desc, eq, inArray, or, type SQL, sql } from 'drizzle-orm';
import type { Activity } from '../../domain/activity.js';
import { type Audience, canSee, type Viewer } from '../../domain/events.js';
import type { ActivityQuery, ActivityRepository } from '../../repositories/activity.js';
import { activities } from './schema/activity.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

type ActivityRow = typeof activities.$inferSelect;

function audienceOf(row: ActivityRow): Audience {
  if (row.audienceKind === 'users') return { kind: 'users', userIds: row.audienceUserIds ?? [] };
  return { kind: row.audienceKind };
}

function toActivity(row: ActivityRow): Activity {
  return {
    id: row.id,
    projectId: row.projectId,
    type: row.type,
    actorId: row.actorId,
    via: row.via,
    object:
      row.objectKind === null || row.objectId === null
        ? null
        : { kind: row.objectKind, id: row.objectId },
    data: row.data,
    audience: audienceOf(row),
    createdAt: row.createdAt,
  };
}

/** The audiences of a whole project, or a part of it, as opposed to named people. */
const PROJECT_AUDIENCES = ['everyone', 'members', 'owners'] as const;

/** The entries `viewer` may see: what `canSee` decides, in SQL. */
function visibleTo(viewer: Viewer): SQL {
  const kinds = PROJECT_AUDIENCES.filter((kind) => canSee({ audience: { kind } }, viewer));
  const named = and(
    eq(activities.audienceKind, 'users'),
    sql`${viewer.userId}::uuid = any(${activities.audienceUserIds})`,
  )!;
  return kinds.length === 0 ? named : or(inArray(activities.audienceKind, kinds), named)!;
}

export class PostgresActivityRepository implements ActivityRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insert(activity: Activity): Promise<boolean> {
    const { object, audience, ...row } = activity;
    const inserted = await this.#uow
      .executor()
      .insert(activities)
      .values({
        ...row,
        objectKind: object?.kind ?? null,
        objectId: object?.id ?? null,
        audienceKind: audience.kind,
        audienceUserIds: audience.kind === 'users' ? [...audience.userIds] : null,
      })
      .onConflictDoNothing({ target: activities.id })
      .returning({ id: activities.id });
    return inserted.length === 1;
  }

  async list(projectId: string, query: ActivityQuery): Promise<Activity[]> {
    const { viewer, type, actorId, before, limit } = query;
    const conditions: SQL[] = [eq(activities.projectId, projectId), visibleTo(viewer)];
    if (type !== null) {
      conditions.push(
        or(eq(activities.type, type), sql`starts_with(${activities.type}, ${`${type}.`})`)!,
      );
    }
    if (actorId !== null) conditions.push(eq(activities.actorId, actorId));
    if (before !== null) {
      conditions.push(
        sql`(${activities.createdAt}, ${activities.id}) < (${before.createdAt.toISOString()}::timestamptz, ${before.id}::uuid)`,
      );
    }
    const rows = await this.#uow
      .executor()
      .select()
      .from(activities)
      .where(and(...conditions))
      .orderBy(desc(activities.createdAt), desc(activities.id))
      .limit(limit + 1);
    return rows.map(toActivity);
  }
}
