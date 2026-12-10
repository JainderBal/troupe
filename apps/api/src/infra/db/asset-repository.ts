import { and, asc, desc, eq, inArray, isNull, type SQL, sql } from 'drizzle-orm';
import type { Application } from '../../domain/applications.js';
import type { Asset } from '../../domain/assets.js';
import {
  type AssetQuery,
  type AssetRepository,
  assetNotFound,
  type TaskAttachment,
} from '../../repositories/assets.js';
import { assets, discardedObjects, taskAttachments } from './schema/assets.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

type AssetRow = typeof assets.$inferSelect;

function toAsset(row: AssetRow): Asset {
  return {
    id: row.id,
    projectId: row.projectId,
    scope: row.scope,
    applicationId: row.applicationId,
    kind: row.kind,
    status: row.status,
    title: row.title,
    file:
      row.kind === 'file'
        ? {
            name: row.fileName!,
            mediaType: row.mediaType!,
            size: row.size!,
            key: row.storageKey!,
          }
        : null,
    url: row.url,
    addedBy: row.addedBy,
    via: row.via,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    addedAt: row.addedAt,
  };
}

function toRow(asset: Asset): AssetRow {
  return {
    id: asset.id,
    projectId: asset.projectId,
    scope: asset.scope,
    applicationId: asset.applicationId,
    kind: asset.kind,
    status: asset.status,
    title: asset.title,
    fileName: asset.file?.name ?? null,
    mediaType: asset.file?.mediaType ?? null,
    size: asset.file?.size ?? null,
    storageKey: asset.file?.key ?? null,
    url: asset.url,
    addedBy: asset.addedBy,
    via: asset.via,
    createdAt: asset.createdAt,
    expiresAt: asset.expiresAt,
    addedAt: asset.addedAt,
  };
}

export class PostgresAssetRepository implements AssetRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insert(asset: Asset): Promise<void> {
    await this.#uow.executor().insert(assets).values(toRow(asset));
  }

  async get(projectId: string, id: string): Promise<Asset | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(assets)
      .where(and(eq(assets.projectId, projectId), eq(assets.scope, 'project'), eq(assets.id, id)));
    return row === undefined ? null : toAsset(row);
  }

  async getReady(projectId: string, ids: readonly string[]): Promise<Asset[]> {
    if (ids.length === 0) return [];
    const rows = await this.#uow
      .executor()
      .select()
      .from(assets)
      .where(
        and(
          eq(assets.projectId, projectId),
          eq(assets.scope, 'project'),
          eq(assets.status, 'ready'),
          inArray(assets.id, [...ids]),
        ),
      );
    return rows.map(toAsset);
  }

  async update(asset: Asset): Promise<void> {
    const { id, projectId, ...changes } = toRow(asset);
    const updated = await this.#uow
      .executor()
      .update(assets)
      .set(changes)
      .where(and(eq(assets.projectId, projectId), eq(assets.id, id)))
      .returning({ id: assets.id });
    if (updated.length === 0) throw assetNotFound();
  }

  async delete(projectId: string, id: string): Promise<void> {
    await this.#uow
      .executor()
      .delete(assets)
      .where(and(eq(assets.projectId, projectId), eq(assets.id, id)));
  }

  async list(projectId: string, query: AssetQuery): Promise<Asset[]> {
    const { kind, before, limit } = query;
    const conditions: SQL[] = [
      eq(assets.projectId, projectId),
      eq(assets.scope, 'project'),
      eq(assets.status, 'ready'),
    ];
    if (kind !== null) conditions.push(eq(assets.kind, kind));
    if (before !== null) {
      conditions.push(
        sql`(${assets.addedAt}, ${assets.id}) < (${before.addedAt.toISOString()}::timestamptz, ${before.id}::uuid)`,
      );
    }
    const rows = await this.#uow
      .executor()
      .select()
      .from(assets)
      .where(and(...conditions))
      .orderBy(desc(assets.addedAt), desc(assets.id))
      .limit(limit + 1);
    return rows.map(toAsset);
  }

  async storageUsed(projectId: string): Promise<number> {
    const [row] = await this.#uow
      .executor()
      .select({ bytes: sql<string>`coalesce(sum(${assets.size}), 0)` })
      .from(assets)
      .where(and(eq(assets.projectId, projectId), eq(assets.scope, 'project')));
    return Number(row?.bytes ?? 0);
  }

  async attachToTask(attachment: TaskAttachment): Promise<boolean> {
    const inserted = await this.#uow
      .executor()
      .insert(taskAttachments)
      .values(attachment)
      .onConflictDoNothing()
      .returning({ assetId: taskAttachments.assetId });
    return inserted.length > 0;
  }

  async detachFromTask(taskId: string, assetId: string): Promise<boolean> {
    const deleted = await this.#uow
      .executor()
      .delete(taskAttachments)
      .where(and(eq(taskAttachments.taskId, taskId), eq(taskAttachments.assetId, assetId)))
      .returning({ assetId: taskAttachments.assetId });
    return deleted.length > 0;
  }

  async taskAttachments(taskId: string): Promise<Asset[]> {
    const rows = await this.#uow
      .executor()
      .select({ asset: assets })
      .from(taskAttachments)
      .innerJoin(assets, eq(assets.id, taskAttachments.assetId))
      .where(eq(taskAttachments.taskId, taskId))
      .orderBy(asc(taskAttachments.attachedAt), asc(taskAttachments.assetId));
    return rows.map(({ asset }) => toAsset(asset));
  }

  async deleteExpired(now: Date, limit: number): Promise<Asset[]> {
    const executor = this.#uow.executor();
    // Skips rows another cleanup holds, so two never wait on each other.
    const expired = executor
      .select({ id: assets.id })
      .from(assets)
      .where(
        and(
          eq(assets.status, 'pending'),
          sql`${assets.expiresAt} <= ${now.toISOString()}::timestamptz`,
        ),
      )
      .orderBy(asc(assets.expiresAt), asc(assets.id))
      .limit(limit)
      .for('update', { skipLocked: true });
    const rows = await executor.delete(assets).where(inArray(assets.id, expired)).returning();
    return rows
      .map(toAsset)
      .sort(
        (a, b) =>
          a.expiresAt!.getTime() - b.expiresAt!.getTime() ||
          (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      );
  }

  async discardedKeys(limit: number): Promise<string[]> {
    const rows = await this.#uow
      .executor()
      .select({ key: discardedObjects.key })
      .from(discardedObjects)
      .orderBy(asc(discardedObjects.discardedAt), asc(discardedObjects.key))
      .limit(limit);
    return rows.map(({ key }) => key);
  }

  async forgetDiscarded(keys: readonly string[]): Promise<void> {
    if (keys.length === 0) return;
    await this.#uow
      .executor()
      .delete(discardedObjects)
      .where(inArray(discardedObjects.key, [...keys]));
  }

  async getApplicationFile(projectId: string, id: string): Promise<Asset | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(assets)
      .where(
        and(eq(assets.projectId, projectId), eq(assets.scope, 'application'), eq(assets.id, id)),
      );
    return row === undefined ? null : toAsset(row);
  }

  async waitingApplicationFiles(projectId: string, userId: string): Promise<Asset[]> {
    const rows = await this.#uow
      .executor()
      .select()
      .from(assets)
      .where(
        and(
          eq(assets.projectId, projectId),
          eq(assets.scope, 'application'),
          eq(assets.addedBy, userId),
          isNull(assets.applicationId),
        ),
      )
      .orderBy(asc(assets.createdAt), asc(assets.id));
    return rows.map(toAsset);
  }

  async applicationFiles(applicationId: string): Promise<Asset[]> {
    const rows = await this.#uow
      .executor()
      .select()
      .from(assets)
      .where(eq(assets.applicationId, applicationId))
      .orderBy(asc(assets.createdAt), asc(assets.id));
    return rows.map(toAsset);
  }

  async applicationFileCounts(
    applicationIds: readonly string[],
  ): Promise<ReadonlyMap<string, number>> {
    if (applicationIds.length === 0) return new Map();
    const rows = await this.#uow
      .executor()
      .select({ applicationId: assets.applicationId, count: sql<number>`count(*)::int` })
      .from(assets)
      .where(inArray(assets.applicationId, [...applicationIds]))
      .groupBy(assets.applicationId);
    return new Map(
      rows.flatMap(({ applicationId, count }) =>
        applicationId === null ? [] : [[applicationId, count] as const],
      ),
    );
  }

  async attachToApplication(
    application: Pick<Application, 'id' | 'projectId' | 'applicantId'>,
    ids: readonly string[],
  ): Promise<number> {
    if (ids.length === 0) return 0;
    const attached = await this.#uow
      .executor()
      .update(assets)
      .set({ applicationId: application.id })
      .where(
        and(
          eq(assets.projectId, application.projectId),
          eq(assets.scope, 'application'),
          eq(assets.status, 'ready'),
          eq(assets.addedBy, application.applicantId),
          isNull(assets.applicationId),
          inArray(assets.id, [...ids]),
        ),
      )
      .returning({ id: assets.id });
    return attached.length;
  }

  async deleteUnusedApplicationFiles(before: Date, limit: number): Promise<Asset[]> {
    const executor = this.#uow.executor();
    // Skips rows another cleanup holds, so two never wait on each other.
    const unused = executor
      .select({ id: assets.id })
      .from(assets)
      .where(
        and(
          eq(assets.scope, 'application'),
          isNull(assets.applicationId),
          sql`${assets.createdAt} <= ${before.toISOString()}::timestamptz`,
        ),
      )
      .orderBy(asc(assets.createdAt), asc(assets.id))
      .limit(limit)
      .for('update', { skipLocked: true });
    const rows = await executor.delete(assets).where(inArray(assets.id, unused)).returning();
    return rows
      .map(toAsset)
      .sort(
        (a, b) =>
          a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      );
  }
}
