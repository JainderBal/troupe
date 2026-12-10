import type { Application } from '../../domain/applications.js';
import type { Asset } from '../../domain/assets.js';
import type { Cost } from '../../domain/costs.js';
import {
  type AssetQuery,
  type AssetRepository,
  assetNotFound,
  type TaskAttachment,
} from '../assets.js';
import { COSTS } from './costs.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

interface AttachmentRow extends TaskAttachment {
  /** `taskId/assetId`: one row each. */
  readonly id: string;
}

/** A stored object to delete, by its key, in the order the files went. */
interface DiscardedRow {
  readonly id: string;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Most recently added first; ties by id, highest first. */
function byAddedDescending(a: Asset, b: Asset): number {
  return (b.addedAt?.getTime() ?? 0) - (a.addedAt?.getTime() ?? 0) || compare(b.id, a.id);
}

/**
 * The memory tables of assets and what hangs off them, for the repositories whose deletes cascade
 * into them in Postgres: projects (every asset) and tasks (their attachments).
 */
export class MemoryAssetTables {
  readonly assets: MemoryTable<Asset>;
  readonly attachments: MemoryTable<AttachmentRow>;
  readonly discarded: MemoryTable<DiscardedRow>;
  readonly costs: MemoryTable<Cost>;

  constructor(store: MemoryStore) {
    this.assets = new MemoryTable(store, 'assets');
    this.attachments = new MemoryTable(store, 'task_attachments');
    this.discarded = new MemoryTable(store, 'discarded_objects');
    this.costs = new MemoryTable(store, COSTS);
  }

  /**
   * What Postgres does as an asset's row goes: its attachments go with it, a cost's receipt that
   * showed it keeps the rest (#44), and a file's key waits for the cleanup job (the trigger
   * `assets_discard_object`).
   */
  remove(asset: Asset): void {
    for (const attachment of this.attachments.all()) {
      if (attachment.assetId === asset.id) this.attachments.delete(attachment.id);
    }
    for (const cost of this.costs.all()) {
      if (cost.receipt?.assetId !== asset.id) continue;
      this.costs.update({ ...cost, receipt: { ...cost.receipt, assetId: null } });
    }
    const key = asset.file?.key;
    if (key !== undefined && this.discarded.get(key) === null) this.discarded.insert({ id: key });
    this.assets.delete(asset.id);
  }

  /** What Postgres cascades as a task goes: what was attached to it. */
  removeTask(taskId: string): void {
    for (const attachment of this.attachments.all()) {
      if (attachment.taskId === taskId) this.attachments.delete(attachment.id);
    }
  }

  /** What Postgres cascades as a project goes: its assets. */
  removeProject(projectId: string): void {
    for (const asset of this.assets.all()) {
      if (asset.projectId === projectId) this.remove(asset);
    }
  }
}

export class MemoryAssetRepository implements AssetRepository {
  readonly #tables: MemoryAssetTables;

  constructor(store: MemoryStore) {
    this.#tables = new MemoryAssetTables(store);
  }

  insert(asset: Asset): Promise<void> {
    this.#tables.assets.insert(asset);
    return Promise.resolve();
  }

  get(projectId: string, id: string): Promise<Asset | null> {
    const asset = this.#tables.assets.get(id);
    return Promise.resolve(
      asset?.projectId === projectId && asset.scope === 'project' ? asset : null,
    );
  }

  getReady(projectId: string, ids: readonly string[]): Promise<Asset[]> {
    const wanted = new Set(ids);
    return Promise.resolve(
      this.#tables.assets
        .all()
        .filter(
          (asset) =>
            asset.projectId === projectId &&
            asset.scope === 'project' &&
            asset.status === 'ready' &&
            wanted.has(asset.id),
        ),
    );
  }

  update(asset: Asset): Promise<void> {
    if (this.#tables.assets.get(asset.id)?.projectId !== asset.projectId) {
      return Promise.reject(assetNotFound());
    }
    this.#tables.assets.update(asset);
    return Promise.resolve();
  }

  delete(projectId: string, id: string): Promise<void> {
    const asset = this.#tables.assets.get(id);
    if (asset?.projectId === projectId) this.#tables.remove(asset);
    return Promise.resolve();
  }

  list(projectId: string, query: AssetQuery): Promise<Asset[]> {
    const { kind, before, limit } = query;
    return Promise.resolve(
      this.#tables.assets
        .all()
        .filter(
          (asset) =>
            asset.projectId === projectId &&
            asset.scope === 'project' &&
            asset.status === 'ready' &&
            (kind === null || asset.kind === kind) &&
            (before === null ||
              byAddedDescending(asset, { ...asset, addedAt: before.addedAt, id: before.id }) > 0),
        )
        .sort(byAddedDescending)
        .slice(0, limit + 1),
    );
  }

  storageUsed(projectId: string): Promise<number> {
    return Promise.resolve(
      this.#tables.assets
        .all()
        .filter((asset) => asset.projectId === projectId && asset.scope === 'project')
        .reduce((sum, asset) => sum + (asset.file?.size ?? 0), 0),
    );
  }

  attachToTask(attachment: TaskAttachment): Promise<boolean> {
    const id = `${attachment.taskId}/${attachment.assetId}`;
    if (this.#tables.attachments.get(id) !== null) return Promise.resolve(false);
    this.#tables.attachments.insert({ id, ...attachment });
    return Promise.resolve(true);
  }

  detachFromTask(taskId: string, assetId: string): Promise<boolean> {
    return Promise.resolve(this.#tables.attachments.delete(`${taskId}/${assetId}`));
  }

  taskAttachments(taskId: string): Promise<Asset[]> {
    return Promise.resolve(
      this.#tables.attachments
        .all()
        .filter((attachment) => attachment.taskId === taskId)
        .sort(
          (a, b) =>
            a.attachedAt.getTime() - b.attachedAt.getTime() || compare(a.assetId, b.assetId),
        )
        .flatMap(({ assetId }) => this.#tables.assets.get(assetId) ?? []),
    );
  }

  deleteExpired(now: Date, limit: number): Promise<Asset[]> {
    const expired = this.#tables.assets
      .all()
      .filter(
        (asset) =>
          asset.status === 'pending' &&
          asset.expiresAt !== null &&
          asset.expiresAt.getTime() <= now.getTime(),
      )
      .sort((a, b) => a.expiresAt!.getTime() - b.expiresAt!.getTime() || compare(a.id, b.id))
      .slice(0, limit);
    for (const asset of expired) this.#tables.remove(asset);
    return Promise.resolve(expired);
  }

  discardedKeys(limit: number): Promise<string[]> {
    return Promise.resolve(
      this.#tables.discarded
        .all()
        .slice(0, limit)
        .map(({ id }) => id),
    );
  }

  forgetDiscarded(keys: readonly string[]): Promise<void> {
    for (const key of keys) this.#tables.discarded.delete(key);
    return Promise.resolve();
  }

  getApplicationFile(projectId: string, id: string): Promise<Asset | null> {
    const asset = this.#tables.assets.get(id);
    return Promise.resolve(
      asset?.projectId === projectId && asset.scope === 'application' ? asset : null,
    );
  }

  waitingApplicationFiles(projectId: string, userId: string): Promise<Asset[]> {
    return Promise.resolve(
      this.#applicationFiles(
        (asset) =>
          asset.projectId === projectId && asset.addedBy === userId && asset.applicationId === null,
      ),
    );
  }

  applicationFiles(applicationId: string): Promise<Asset[]> {
    return Promise.resolve(
      this.#applicationFiles((asset) => asset.applicationId === applicationId),
    );
  }

  applicationFileCounts(applicationIds: readonly string[]): Promise<ReadonlyMap<string, number>> {
    const wanted = new Set(applicationIds);
    const counts = new Map<string, number>();
    for (const { applicationId } of this.#applicationFiles(
      (asset) => asset.applicationId !== null && wanted.has(asset.applicationId),
    )) {
      if (applicationId !== null) counts.set(applicationId, (counts.get(applicationId) ?? 0) + 1);
    }
    return Promise.resolve(counts);
  }

  attachToApplication(
    application: Pick<Application, 'id' | 'projectId' | 'applicantId'>,
    ids: readonly string[],
  ): Promise<number> {
    let attached = 0;
    for (const id of new Set(ids)) {
      const asset = this.#tables.assets.get(id);
      if (
        asset?.projectId !== application.projectId ||
        asset.scope !== 'application' ||
        asset.status !== 'ready' ||
        asset.addedBy !== application.applicantId ||
        asset.applicationId !== null
      ) {
        continue;
      }
      this.#tables.assets.update({ ...asset, applicationId: application.id });
      attached += 1;
    }
    return Promise.resolve(attached);
  }

  deleteUnusedApplicationFiles(before: Date, limit: number): Promise<Asset[]> {
    const unused = this.#applicationFiles(
      (asset) => asset.applicationId === null && asset.createdAt.getTime() <= before.getTime(),
    ).slice(0, limit);
    for (const asset of unused) this.#tables.remove(asset);
    return Promise.resolve(unused);
  }

  /** Application files that pass `keep`, the oldest first (ties by id). */
  #applicationFiles(keep: (asset: Asset) => boolean): Asset[] {
    return this.#tables.assets
      .all()
      .filter((asset) => asset.scope === 'application' && keep(asset))
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || compare(a.id, b.id));
  }
}
