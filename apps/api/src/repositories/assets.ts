import type { Asset, AssetKind } from '../domain/assets.js';
import { NotFound } from '../domain/errors.js';

/** The same answer for an asset that does not exist and someone else's unfinished upload. */
export function assetNotFound(): NotFound {
  return new NotFound('asset_not_found', 'File or link not found.');
}

/** Where a page of a project's files and links resumes: after the asset added then. */
export interface AssetPosition {
  readonly addedAt: Date;
  readonly id: string;
}

export interface AssetQuery {
  /** Files or links alone, or both. */
  readonly kind: AssetKind | null;
  readonly before: AssetPosition | null;
  readonly limit: number;
}

/** A file or link attached to a task. */
export interface TaskAttachment {
  readonly taskId: string;
  readonly assetId: string;
  readonly attachedBy: string;
  readonly attachedAt: Date;
}

/**
 * Files and links (#24), and what they are attached to. They go with their project; an attachment
 * goes with its task or its asset. Messages carry their assets' ids themselves (`Message`).
 *
 * A file's stored object is never left behind: whenever a file goes, by `delete`,
 * `deleteExpired` or with its project, its key is kept for `discardedKeys` until
 * `forgetDiscarded`.
 */
export interface AssetRepository {
  insert(asset: Asset): Promise<void>;
  /** An asset of the project, pending or ready. */
  get(projectId: string, id: string): Promise<Asset | null>;
  /** The project's ready assets among `ids`, in no particular order. */
  getReady(projectId: string, ids: readonly string[]): Promise<Asset[]>;
  /**
   * Saves a pending upload as completed.
   *
   * @throws NotFound `asset_not_found` when it is no longer there
   */
  update(asset: Asset): Promise<void>;
  /** Removes an asset, and every attachment of it. */
  delete(projectId: string, id: string): Promise<void>;
  /**
   * The project's ready assets, the most recently added first (ties by id, highest first), from
   * just before `before`, up to `limit + 1`.
   */
  list(projectId: string, query: AssetQuery): Promise<Asset[]>;
  /** The bytes the project's files take, unfinished uploads included. */
  storageUsed(projectId: string): Promise<number>;

  /** Attaches an asset to a task. Returns false when it was already. */
  attachToTask(attachment: TaskAttachment): Promise<boolean>;
  /** Returns false when it was not attached. */
  detachFromTask(taskId: string, assetId: string): Promise<boolean>;
  /** What is attached to the task, in the order it was attached (ties by asset id). */
  taskAttachments(taskId: string): Promise<Asset[]>;

  /** Removes up to `limit` uploads nobody completed that expired by `now`, the oldest first. */
  deleteExpired(now: Date, limit: number): Promise<Asset[]>;
  /** Keys of stored objects whose files are gone, the longest gone first, up to `limit`. */
  discardedKeys(limit: number): Promise<string[]>;
  /** Forgets keys whose objects storage no longer holds. */
  forgetDiscarded(keys: readonly string[]): Promise<void>;
}
