import type { Application } from '../domain/applications.js';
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
 * Files sent with an application (#93) are kept here too, in the `application` scope. Only the
 * methods named for them see them: `get`, `getReady`, `list`, `storageUsed` and the rest see the
 * project's own assets alone, so an applicant's file never joins the project's.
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

  // --- Application files (#93) ------------------------------------------------------------------

  /** A file of the project's `application` scope, pending or ready, in an application or not. */
  getApplicationFile(projectId: string, id: string): Promise<Asset | null>;
  /**
   * The files `userId` uploaded for an application to the project that are in none yet, pending
   * or ready, the oldest first (ties by id).
   */
  waitingApplicationFiles(projectId: string, userId: string): Promise<Asset[]>;
  /** The files that went in with an application, the oldest first (ties by id). */
  applicationFiles(applicationId: string): Promise<Asset[]>;
  /** How many files went in with each of the applications, for those with any (#96). */
  applicationFileCounts(applicationIds: readonly string[]): Promise<ReadonlyMap<string, number>>;
  /**
   * Puts into the application the ready files among `ids` that its applicant uploaded to its
   * project and that are in no application yet.
   *
   * @returns how many it put in: any other id is left alone
   */
  attachToApplication(
    application: Pick<Application, 'id' | 'projectId' | 'applicantId'>,
    ids: readonly string[],
  ): Promise<number>;
  /**
   * Removes up to `limit` application files that went in no application and were uploaded by
   * `before`, the oldest first, discarding their stored objects as `delete` does.
   */
  deleteUnusedApplicationFiles(before: Date, limit: number): Promise<Asset[]>;
}
