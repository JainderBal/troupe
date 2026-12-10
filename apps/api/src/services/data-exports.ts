import {
  assertDownloadable,
  assertNoneInProgress,
  type DataExport,
  type DataExportState,
  dataExportNotFound,
  pendingExport,
  readyExport,
  stateOf,
} from '../domain/data-exports.js';
import { isUuid } from '../domain/ids.js';
import type { Actor } from '../domain/users.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { JobQueue } from '../ports/jobs.js';
import type { Logger } from '../ports/logger.js';
import type { DataExportRepository } from '../repositories/data-exports.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { UserRepository } from '../repositories/users.js';
import { assertWebActor } from './authz.js';
import type { EmailService } from './email/email-service.js';
import { dataExportReadyEmail } from './email/privacy.js';
import type { EventRecorder } from './events.js';
import type { PersonalData } from './personal-data.js';

/** The queue of the job that builds an export's archive. */
export const DATA_EXPORT_QUEUE = 'data-exports.build';

export interface DataExportServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly exports: DataExportRepository;
  readonly users: UserRepository;
  readonly personalData: PersonalData;
  readonly email: EmailService;
  readonly jobs: JobQueue;
  readonly events: EventRecorder;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  readonly logger: Logger;
  /** The web app's origin: the email sends people to the page where they download it. */
  readonly webUrl: string;
}

/** An export as its person sees it. */
export interface DataExportView {
  readonly dataExport: DataExport;
  readonly state: DataExportState;
}

/** A ready export's archive, to download. */
export interface DataExportDownload {
  /** The JSON document, as kept. */
  readonly archive: string;
  readonly filename: string;
}

function utcText(date: Date): string {
  return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/**
 * Exports of a person's own data (#58). Asking records it in their security log and queues a job,
 * which gathers everything Troupe keeps about them into one JSON archive and emails them that it
 * is ready. Only they download it, signed in to the web app: never an agent, never by a link. It
 * is deleted a week after it is ready, and at once with their account.
 */
export class DataExportService {
  readonly #deps: DataExportServiceDeps;

  constructor(deps: DataExportServiceDeps) {
    this.#deps = deps;
  }

  /**
   * Asks for an export of the actor's data, made in the background.
   *
   * @throws Forbidden `agent_not_allowed`: only the person, in the web app
   * @throws InvalidState `data_export_in_progress` while their last one is being made
   */
  async request(actor: Actor): Promise<DataExportView> {
    assertWebActor(actor);
    const { unitOfWork, exports, jobs, events, ids, clock, logger } = this.#deps;
    const created = await unitOfWork.run(async () => {
      // The person's row, locked: two requests at once take turns, and the second finds the first.
      await this.#deps.users.getForUpdate(actor.userId);
      const now = clock.now();
      assertNoneInProgress(await exports.listOf(actor.userId), now);
      const pending = pendingExport(ids.next(), actor.userId, now);
      await exports.insert(pending);
      await jobs.enqueue(DATA_EXPORT_QUEUE, { exportId: pending.id }, { key: pending.id });
      await events.record({
        type: 'data_export.requested',
        projectId: null,
        actor,
        audience: { kind: 'users', userIds: [actor.userId] },
        payload: { exportId: pending.id },
      });
      return pending;
    });
    logger.info({ exportId: created.id }, 'data export requested');
    return { dataExport: created, state: 'pending' };
  }

  /**
   * The actor's exports, newest first.
   *
   * @throws Forbidden `agent_not_allowed`
   */
  async list(actor: Actor): Promise<DataExportView[]> {
    assertWebActor(actor);
    const now = this.#deps.clock.now();
    return (await this.#deps.exports.listOf(actor.userId)).map((dataExport) => ({
      dataExport,
      state: stateOf(dataExport, now),
    }));
  }

  /**
   * One of the actor's ready exports, to download.
   *
   * @throws NotFound `data_export_not_found`, for anyone else's too
   * @throws Forbidden `agent_not_allowed`
   * @throws InvalidState `data_export_not_ready` or `data_export_failed`
   * @throws Gone `data_export_expired`
   */
  async download(actor: Actor, exportId: string): Promise<DataExportDownload> {
    assertWebActor(actor);
    const { exports, clock, logger } = this.#deps;
    const found = isUuid(exportId) ? await exports.get(actor.userId, exportId) : null;
    if (found === null) throw dataExportNotFound();
    assertDownloadable(found, clock.now());
    const archive = await exports.archive(found.id);
    if (archive === null) throw dataExportNotFound();
    logger.info({ exportId: found.id }, 'data export downloaded');
    return { archive, filename: `troupe-data-${found.createdAt.toISOString().slice(0, 10)}.json` };
  }

  /**
   * The job: gathers the person's archive, keeps it and emails them that it is ready. A second
   * run, or a run for an export gone with its account, changes nothing.
   */
  async build(exportId: string): Promise<void> {
    const { unitOfWork, exports, users, personalData, email, clock, logger, webUrl } = this.#deps;
    const pending = await exports.getById(exportId);
    if (pending?.status !== 'pending') return;
    const archive = await personalData.collect(pending.userId, clock.now());
    if (archive === null) return;
    const document = JSON.stringify(archive);
    const ready = readyExport(pending, Buffer.byteLength(document, 'utf8'), clock.now());
    const saved = await unitOfWork.run(async () => {
      if (!(await exports.saveArchive(ready, document))) return false;
      const user = await users.get(ready.userId);
      if (user !== null && user.email !== null && user.deletedAt === null) {
        await email.queue({
          to: user.email,
          template: dataExportReadyEmail,
          data: { url: `${webUrl}/settings/data`, until: utcText(ready.expiresAt!) },
        });
      }
      return true;
    });
    if (saved) logger.info({ exportId, bytes: ready.bytes }, 'data export ready');
  }

  /** Deletes a deleted account's exports (§13), archives too. In the caller's unit. */
  async forgetUser(userId: string): Promise<void> {
    const deleted = await this.#deps.exports.deleteOf(userId);
    if (deleted > 0) this.#deps.logger.info({ deleted }, 'data exports deleted: account deleted');
  }
}
