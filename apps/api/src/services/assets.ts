import { UNUSED_APPLICATION_FILE_TTL_MS } from '../domain/applications.js';
import {
  type Asset,
  type AssetKind,
  assertRoomFor,
  assertUploadOpen,
  assetOwnership,
  attachmentDisposition,
  DOWNLOAD_URL_TTL_MS,
  downloadContentType,
  MAX_TASK_ATTACHMENTS,
  newLink,
  pendingFile,
  planUpload,
  readyFile,
  SNIFF_BYTES,
  UPLOAD_URL_TTL_MS,
  type UploadInput,
  uploadMismatch,
  uploadMismatches,
} from '../domain/assets.js';
import { InvalidState } from '../domain/errors.js';
import type { EventPayload } from '../domain/events.js';
import { isUuid } from '../domain/ids.js';
import { type Page, pageRequest, timePosition, toPage } from '../domain/pagination.js';
import { type Task, taskOwnership } from '../domain/tasks.js';
import type { Actor } from '../domain/users.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { Logger } from '../ports/logger.js';
import type { ObjectStorage, SignedUpload } from '../ports/storage.js';
import { type AssetRepository, assetNotFound } from '../repositories/assets.js';
import { type TaskRepository, taskNotFound } from '../repositories/tasks.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import { assertAllowed, type Authz } from './authz.js';
import type { EventRecorder } from './events.js';

export interface AssetServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly assets: AssetRepository;
  readonly tasks: TaskRepository;
  readonly storage: ObjectStorage;
  readonly authz: Authz;
  readonly events: EventRecorder;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  readonly logger: Logger;
}

/** How many expired uploads, or discarded objects, one round of the cleanup takes on. */
export const CLEANUP_BATCH = 100;
/** Rounds per cleanup run, so one run ends even while uploads keep expiring. */
export const CLEANUP_ROUNDS = 20;

/** A file the actor may now upload: its asset, pending until completed, and where to send it. */
export interface UploadTicket {
  readonly asset: Asset;
  readonly upload: SignedUpload;
}

export interface LinkInput {
  readonly url: string;
  readonly title?: string | null;
}

export interface AssetsInput {
  /** Files or links alone; both when left out. */
  readonly kind?: AssetKind | null;
  readonly limit?: number;
  readonly cursor?: string | null;
}

/** A short-lived URL to download a file from. */
export interface Download {
  readonly url: string;
  readonly expiresAt: Date;
}

/** What one cleanup run did. */
export interface CleanUpResult {
  /** Uploads nobody completed in time, removed. */
  readonly expired: number;
  /** Files uploaded for an application that never went in one (#93), removed. */
  readonly unused: number;
  /** Stored objects of files that are gone, deleted from storage. */
  readonly deleted: number;
}

/** What asset events say: the asset and enough to word it, never a URL or a file's contents. */
function assetPayload(asset: Asset): EventPayload {
  return {
    assetId: asset.id,
    kind: asset.kind,
    title: asset.title,
    mediaType: asset.file?.mediaType ?? null,
    size: asset.file?.size ?? null,
  };
}

/** Whether the actor sees the asset: everyone sees ready ones, only its uploader a pending one. */
function visibleTo(asset: Asset, actor: Actor): boolean {
  return asset.status === 'ready' || asset.addedBy === actor.userId;
}

/**
 * Files and links (#24). A file never passes through the API: the actor asks to upload it
 * (`requestUpload`), sends it to storage with the signed URL they get back, then completes it
 * (`complete`), which checks what storage holds against what was announced (size, type, and the
 * first bytes) before the project sees it. Downloads are signed URLs too, always serving the file
 * as an attachment. A link is added at once.
 *
 * Every ready asset is the whole project's: attaching one to a task or to a message in a lane
 * shares no more than the project already sees. Agents read and download them; adding and
 * attaching are for the creator in the web app for now (#29).
 *
 * Nothing waits on storage while holding the project's lock: uploads are checked before the lock
 * is taken, and again under it. Stored objects of files that go are deleted by `cleanUp`, which
 * also removes uploads nobody completed.
 */
export class AssetService {
  readonly #deps: AssetServiceDeps;

  constructor(deps: AssetServiceDeps) {
    this.#deps = deps;
  }

  /**
   * Plans an upload: a pending file, and a URL the actor sends it to with one PUT, signed for its
   * exact type and size for `UPLOAD_URL_TTL_MS`. Pending files count towards the project's
   * storage until they are completed or expire.
   *
   * @throws Validation `asset_invalid`
   * @throws InvalidState `storage_full` or `project_done`
   * @throws ExternalService `storage_unavailable`
   */
  async requestUpload(actor: Actor, projectId: string, input: UploadInput): Promise<UploadTicket> {
    const plan = planUpload(input);
    const { unitOfWork, authz, assets, storage, ids, clock, logger } = this.#deps;
    const ticket = await unitOfWork.run(async () => {
      await authz.require(actor, projectId, 'asset.add', { forUpdate: true });
      assertRoomFor(plan.size, await assets.storageUsed(projectId));
      const now = clock.now();
      const asset = pendingFile(plan, { id: ids.next(), projectId, now }, actor);
      await assets.insert(asset);
      // Signing is computed here, without a request to storage; if it fails, nothing is kept.
      const upload = await storage.signUpload({
        key: asset.file!.key,
        contentType: asset.file!.mediaType,
        size: asset.file!.size,
        expiresAt: new Date(now.getTime() + UPLOAD_URL_TTL_MS),
      });
      return { asset, upload };
    });
    logger.info(
      { projectId, assetId: ticket.asset.id, size: plan.size, mediaType: plan.mediaType },
      'upload requested',
    );
    return ticket;
  }

  /**
   * Completes one of the actor's uploads once the file is in storage, making it the project's. A
   * stored file that is not the one announced is deleted, and the upload stays pending for the
   * file to be sent again. Completing a file that is ready already returns it, as long as the
   * actor may still add files: completing is a change, refused to agents and in a done project.
   *
   * @throws NotFound `asset_not_found`, for someone else's pending upload too
   * @throws InvalidState `upload_missing`, `upload_expired` or `project_done`
   * @throws Validation `upload_mismatch`
   * @throws ExternalService `storage_unavailable`
   */
  async complete(actor: Actor, projectId: string, assetId: string): Promise<Asset> {
    const { unitOfWork, authz, assets, storage, events, clock, logger } = this.#deps;
    // Read and checked before the lock: storage may be slow, and the lock is the project's.
    assertAllowed(actor, await authz.access(actor, projectId), 'asset.add');
    const found = await this.#visible(actor, projectId, assetId);
    if (found.status === 'ready') return found;
    assertUploadOpen(found, clock.now());
    await checkStoredFile(storage, logger, found);

    const result = await unitOfWork.run(async () => {
      assertAllowed(actor, await authz.access(actor, projectId, { forUpdate: true }), 'asset.add');
      const asset = await this.#visible(actor, projectId, assetId);
      if (asset.status === 'ready') return { asset, completed: false };
      assertUploadOpen(asset, clock.now());
      const ready = readyFile(asset, clock.now());
      await assets.update(ready);
      await events.record({
        type: 'asset.added',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: assetPayload(ready),
      });
      return { asset: ready, completed: true };
    });
    if (result.completed) logger.info({ projectId, assetId }, 'upload completed');
    return result.asset;
  }

  /**
   * Adds a link: an http or https URL, titled after its address unless given a title.
   *
   * @throws Validation `asset_invalid`
   * @throws InvalidState `project_done`
   */
  async addLink(actor: Actor, projectId: string, input: LinkInput): Promise<Asset> {
    const { unitOfWork, authz, assets, events, ids, clock, logger } = this.#deps;
    const link = newLink(input, { id: ids.next(), projectId, now: clock.now() }, actor);
    await unitOfWork.run(async () => {
      await authz.require(actor, projectId, 'asset.add', { forUpdate: true });
      await assets.insert(link);
      await events.record({
        type: 'asset.added',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: assetPayload(link),
      });
    });
    logger.info({ projectId, assetId: link.id }, 'link added');
    return link;
  }

  /**
   * A page of the project's files and links, the most recently added first.
   *
   * @throws Validation `invalid_cursor`
   */
  async list(actor: Actor, projectId: string, input: AssetsInput = {}): Promise<Page<Asset>> {
    const { authz, assets } = this.#deps;
    await authz.require(actor, projectId, 'workspace.read');
    const page = pageRequest(input);
    const position = page.after === null ? null : timePosition(page.after);
    const rows = await assets.list(projectId, {
      kind: input.kind ?? null,
      before: position === null ? null : { addedAt: position.createdAt, id: position.id },
      limit: page.limit,
    });
    return toPage(rows, page.limit, (asset) => [asset.addedAt!.toISOString(), asset.id]);
  }

  /**
   * One file or link of the project; a pending upload for its uploader alone.
   *
   * @throws NotFound `asset_not_found`
   */
  async get(actor: Actor, projectId: string, assetId: string): Promise<Asset> {
    await this.#deps.authz.require(actor, projectId, 'workspace.read');
    return this.#visible(actor, projectId, assetId);
  }

  /**
   * A URL to download a ready file from, for `DOWNLOAD_URL_TTL_MS`. It serves the file as an
   * attachment, under its name, whatever its type.
   *
   * @throws NotFound `asset_not_found`
   * @throws InvalidState `asset_is_link` or `upload_incomplete`
   * @throws ExternalService `storage_unavailable`
   */
  async download(actor: Actor, projectId: string, assetId: string): Promise<Download> {
    const { authz, storage, clock, logger } = this.#deps;
    await authz.require(actor, projectId, 'workspace.read');
    const asset = await this.#visible(actor, projectId, assetId);
    const download = await signDownload(storage, asset, clock.now());
    logger.info({ projectId, assetId, via: actor.via }, 'download signed');
    return download;
  }

  /**
   * Removes a file or link, from every task and message it was attached to. Members remove what
   * they added; owners anything. A file's stored object goes with the next cleanup; download URLs
   * already handed out work until they expire.
   *
   * @throws NotFound `asset_not_found`
   * @throws Forbidden `not_allowed` for a member and someone else's asset
   * @throws InvalidState `project_done`
   */
  async delete(actor: Actor, projectId: string, assetId: string): Promise<void> {
    const { unitOfWork, authz, assets, events, logger } = this.#deps;
    await unitOfWork.run(async () => {
      const access = await authz.access(actor, projectId, { forUpdate: true });
      const asset = await this.#visible(actor, projectId, assetId);
      assertAllowed(actor, access, 'asset.delete', assetOwnership(asset));
      await assets.delete(projectId, asset.id);
      // Nobody else saw an upload that was never completed.
      if (asset.status !== 'ready') return;
      await events.record({
        type: 'asset.deleted',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: assetPayload(asset),
      });
    });
    logger.info({ projectId, assetId }, 'asset deleted');
  }

  /**
   * What is attached to a task, in the order it was attached.
   *
   * @throws NotFound `task_not_found`
   */
  async attachments(actor: Actor, projectId: string, taskId: string): Promise<Asset[]> {
    const { authz, assets } = this.#deps;
    await authz.require(actor, projectId, 'workspace.read');
    const task = await this.#task(projectId, taskId);
    return assets.taskAttachments(task.id);
  }

  /**
   * Attaches a ready file or link of the project to a task, which is changing the task: members
   * attach to the tasks they created or are assigned to. Attaching it again changes nothing.
   * Returns what is attached to the task.
   *
   * @throws NotFound `task_not_found` or `asset_not_found`
   * @throws Forbidden `not_allowed`
   * @throws InvalidState `too_many_attachments` or `project_done`
   */
  async attach(actor: Actor, projectId: string, taskId: string, assetId: string): Promise<Asset[]> {
    const { unitOfWork, authz, assets, events, clock, logger } = this.#deps;
    const result = await unitOfWork.run(async () => {
      const access = await authz.access(actor, projectId, { forUpdate: true });
      const task = await this.#task(projectId, taskId);
      assertAllowed(actor, access, 'task.update', taskOwnership(task));
      const [asset] = isUuid(assetId) ? await assets.getReady(projectId, [assetId]) : [];
      if (asset === undefined) throw assetNotFound();
      const attached = await assets.taskAttachments(task.id);
      if (attached.some(({ id }) => id === asset.id)) return { attached, changed: false };
      if (attached.length >= MAX_TASK_ATTACHMENTS) {
        throw new InvalidState(
          'too_many_attachments',
          `A task holds at most ${MAX_TASK_ATTACHMENTS} files and links. Remove one first.`,
          { details: { limit: MAX_TASK_ATTACHMENTS } },
        );
      }
      await assets.attachToTask({
        taskId: task.id,
        assetId: asset.id,
        attachedBy: actor.userId,
        attachedAt: clock.now(),
      });
      await events.record({
        type: 'task.asset_attached',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: attachmentPayload(task, asset),
      });
      return { attached: await assets.taskAttachments(task.id), changed: true };
    });
    if (result.changed) logger.info({ projectId, taskId, assetId }, 'asset attached');
    return result.attached;
  }

  /**
   * Takes a file or link off a task; the asset stays in the project. One not attached is fine.
   *
   * @throws NotFound `task_not_found`
   * @throws Forbidden `not_allowed`
   * @throws InvalidState `project_done`
   */
  async detach(actor: Actor, projectId: string, taskId: string, assetId: string): Promise<void> {
    const { unitOfWork, authz, assets, events, logger } = this.#deps;
    const detached = await unitOfWork.run(async () => {
      const access = await authz.access(actor, projectId, { forUpdate: true });
      const task = await this.#task(projectId, taskId);
      assertAllowed(actor, access, 'task.update', taskOwnership(task));
      if (!isUuid(assetId)) return false;
      const [asset] = await assets.getReady(projectId, [assetId]);
      if (asset === undefined || !(await assets.detachFromTask(task.id, asset.id))) return false;
      await events.record({
        type: 'task.asset_detached',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: attachmentPayload(task, asset),
      });
      return true;
    });
    if (detached) logger.info({ projectId, taskId, assetId }, 'asset detached');
  }

  /**
   * Removes uploads nobody completed before they expired, and files uploaded for an application
   * that went in none within `UNUSED_APPLICATION_FILE_TTL_MS` (#93). Then deletes from storage the
   * objects of every file that went, and forgets them once deleted. Each step goes in batches of
   * `CLEANUP_BATCH`, for at most `CLEANUP_ROUNDS` rounds; what is left waits for the next run.
   *
   * @throws ExternalService `storage_unavailable`, once the objects storage did delete are
   *   forgotten
   */
  async cleanUp(): Promise<CleanUpResult> {
    const { assets, storage, clock, logger } = this.#deps;
    let expired = 0;
    for (let round = 0; round < CLEANUP_ROUNDS; round += 1) {
      const removed = await assets.deleteExpired(clock.now(), CLEANUP_BATCH);
      expired += removed.length;
      if (removed.length < CLEANUP_BATCH) break;
    }
    let unused = 0;
    const unusedBefore = new Date(clock.now().getTime() - UNUSED_APPLICATION_FILE_TTL_MS);
    for (let round = 0; round < CLEANUP_ROUNDS; round += 1) {
      const removed = await assets.deleteUnusedApplicationFiles(unusedBefore, CLEANUP_BATCH);
      unused += removed.length;
      if (removed.length < CLEANUP_BATCH) break;
    }
    let deleted = 0;
    for (let round = 0; round < CLEANUP_ROUNDS; round += 1) {
      const keys = await assets.discardedKeys(CLEANUP_BATCH);
      const results = await Promise.allSettled(keys.map((key) => storage.delete(key)));
      const gone = keys.filter((_, index) => results[index]!.status === 'fulfilled');
      if (gone.length > 0) await assets.forgetDiscarded(gone);
      deleted += gone.length;
      const failure = results.find((result) => result.status === 'rejected');
      if (failure !== undefined) {
        logger.warn(
          { expired, unused, deleted, left: keys.length - gone.length },
          'storage cleanup failed',
        );
        throw failure.reason;
      }
      if (keys.length < CLEANUP_BATCH) break;
    }
    if (expired > 0 || unused > 0 || deleted > 0) {
      logger.info({ expired, unused, deleted }, 'storage cleaned up');
    }
    return { expired, unused, deleted };
  }

  /** @throws NotFound `asset_not_found`, for someone else's pending upload too */
  async #visible(actor: Actor, projectId: string, assetId: string): Promise<Asset> {
    const asset = isUuid(assetId) ? await this.#deps.assets.get(projectId, assetId) : null;
    if (asset === null || !visibleTo(asset, actor)) throw assetNotFound();
    return asset;
  }

  /** @throws NotFound `task_not_found` */
  async #task(projectId: string, taskId: string): Promise<Task> {
    const task = isUuid(taskId) ? await this.#deps.tasks.get(projectId, taskId) : null;
    if (task === null) throw taskNotFound();
    return task;
  }
}

/**
 * Checks what storage holds for a pending file against what was announced: its size, its type,
 * and its first bytes. A stored file that isn't the one announced is deleted, so that the right
 * one can be sent again.
 *
 * @throws InvalidState `upload_missing`
 * @throws Validation `upload_mismatch`
 * @throws ExternalService `storage_unavailable`
 */
export async function checkStoredFile(
  storage: ObjectStorage,
  logger: Logger,
  asset: Asset,
): Promise<void> {
  const file = asset.file!;
  const stored = await storage.stat(file.key);
  if (stored === null) {
    throw new InvalidState(
      'upload_missing',
      'The file has not reached storage. Upload it, then complete it.',
    );
  }
  const head = stored.size === file.size ? await storage.readStart(file.key, SNIFF_BYTES) : null;
  const mismatches = uploadMismatches(file, stored, head);
  if (mismatches.length > 0) {
    await storage.delete(file.key);
    logger.warn(
      {
        projectId: asset.projectId,
        assetId: asset.id,
        codes: mismatches.map(({ code }) => code),
      },
      'upload refused',
    );
    throw uploadMismatch(mismatches);
  }
}

/**
 * A URL to download a ready file from, for `DOWNLOAD_URL_TTL_MS`. It serves the file as an
 * attachment, under its name, whatever its type.
 *
 * @throws InvalidState `asset_is_link` or `upload_incomplete`
 * @throws ExternalService `storage_unavailable`
 */
export async function signDownload(
  storage: ObjectStorage,
  asset: Asset,
  now: Date,
): Promise<Download> {
  if (asset.file === null) {
    throw new InvalidState('asset_is_link', 'A link has nothing to download. Open its URL.');
  }
  if (asset.status !== 'ready') {
    throw new InvalidState('upload_incomplete', 'Complete the upload before downloading it.');
  }
  const expiresAt = new Date(now.getTime() + DOWNLOAD_URL_TTL_MS);
  const url = await storage.signDownload({
    key: asset.file.key,
    contentType: downloadContentType(asset.file.mediaType),
    contentDisposition: attachmentDisposition(asset.file.name),
    expiresAt,
  });
  return { url, expiresAt };
}

/** What attachment events say: the task, and the asset attached or taken off. */
function attachmentPayload(task: Task, asset: Asset): EventPayload {
  return {
    taskId: task.id,
    title: task.title,
    assetId: asset.id,
    assetKind: asset.kind,
    assetTitle: asset.title,
  };
}
