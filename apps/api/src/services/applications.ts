import {
  accepted,
  alreadyMember,
  type Applicant,
  applicantGone,
  applicantInProject,
  applicantOf,
  type Application,
  applicationExists,
  type ApplicationInput,
  applicationNotFound,
  type ApplicationStatus,
  APPLICATION_WINDOW_MS,
  assertApplicationFiles,
  assertApplicationRoom,
  assertMayApply,
  checkApplication,
  declined,
  newApplication,
  pendingApplicationFile,
  planApplicationUpload,
  withdrawn,
} from '../domain/applications.js';
import {
  type Asset,
  assertUploadOpen,
  readyFile,
  UPLOAD_URL_TTL_MS,
  type UploadInput,
} from '../domain/assets.js';
import { type EventPayload, systemActor } from '../domain/events.js';
import { isUuid } from '../domain/ids.js';
import { MAX_MEMBERS, projectFull } from '../domain/invitations.js';
import {
  assertSlotLeft,
  joiningMembership,
  parseRefCode,
  slotsLeft,
} from '../domain/memberships.js';
import { type Page, pageRequest, timeCursor, timePosition, toPage } from '../domain/pagination.js';
import { type Project, projectEnded, projectEndedError } from '../domain/projects.js';
import { isPageToken, pageNotFound } from '../domain/public-pages.js';
import { type Role, withStatus } from '../domain/roles.js';
import type { Actor, User } from '../domain/users.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { Logger } from '../ports/logger.js';
import type { RefCodeGenerator } from '../ports/ref-codes.js';
import type { ObjectStorage } from '../ports/storage.js';
import type { ApplicationRepository } from '../repositories/applications.js';
import { type AssetRepository, assetNotFound } from '../repositories/assets.js';
import type { MembershipRepository, ProjectRepository } from '../repositories/projects.js';
import { type RoleRepository, roleNotFound } from '../repositories/roles.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { UserRepository } from '../repositories/users.js';
import { checkStoredFile, type Download, signDownload, type UploadTicket } from './assets.js';
import { assertWebActor, type Authz } from './authz.js';
import type { EventRecorder } from './events.js';
import type { ProposalCanceller } from './terms.js';

export interface ApplicationServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly applications: ApplicationRepository;
  readonly assets: AssetRepository;
  readonly projects: ProjectRepository;
  readonly memberships: MembershipRepository;
  readonly roles: RoleRepository;
  readonly users: UserRepository;
  readonly storage: ObjectStorage;
  readonly authz: Authz;
  readonly events: EventRecorder;
  /** Cancels open terms when an applicant joins (#94): they no longer name everyone. */
  readonly proposals: ProposalCanceller;
  readonly ids: IdGenerator;
  readonly refCodes: RefCodeGenerator;
  readonly clock: Clock;
  readonly logger: Logger;
}

/** An application as its applicant sees it: what they sent, and what they applied to. */
export interface OwnApplication {
  readonly application: Application;
  readonly projectTitle: string;
  readonly roleTitle: string;
}

/** The same, with the files they sent. */
export interface OwnApplicationDetails extends OwnApplication {
  readonly files: readonly Asset[];
}

/** The member whose link brought an applicant. */
export interface Referrer {
  readonly membershipId: string;
  readonly userId: string;
  readonly displayName: string;
}

/** An application as the project's owners see it. */
export interface ApplicationReview {
  readonly application: Application;
  readonly roleTitle: string;
  readonly applicant: Applicant;
  /** The member whose link brought the applicant, while they are in the project. */
  readonly referrer: Referrer | null;
  /** How many files the applicant sent with it. */
  readonly fileCount: number;
}

/** The same, with the files the applicant sent. */
export interface ApplicationReviewDetails extends ApplicationReview {
  readonly files: readonly Asset[];
}

export interface ApplicationsInput {
  /** One role's applications; every role's when left out. */
  readonly roleId?: string | null;
  /** Those in one status; all when left out. */
  readonly status?: ApplicationStatus | null;
  readonly limit?: number;
  readonly cursor?: string | null;
}

export interface OwnApplicationsInput {
  readonly limit?: number;
  readonly cursor?: string | null;
}

export interface DeclineInput {
  /** What to tell the applicant, besides that they weren't picked. */
  readonly message?: string | null;
}

/** What application events say: whose, and for which role; never what the applicant wrote. */
function applicationPayload(application: Application, role: Role | null): EventPayload {
  return {
    applicationId: application.id,
    applicantId: application.applicantId,
    roleId: application.roleId,
    roleTitle: role?.title ?? null,
  };
}

/** All of a person's applications in one read: few enough for anyone (#58). */
const EVERY_APPLICATION = 10_000;

/**
 * Applications to a project's open roles (#93). Anyone signed in who opens a project's page can
 * apply for one of its open roles, through the page's link: with a video link, answers to the
 * role's questions, sample links and files. They see only their own applications, and withdraw
 * them; the project's owners read every application and decline them. Accepting one is #94.
 *
 * An applicant's files go through the upload flow of a project's files (`AssetService`), on the
 * page's link instead of the project's, and in the `application` scope: they never join the
 * project's files, and only their applicant and the project's owners download them.
 *
 * Applying, withdrawing and an applicant's own reads are for the web app alone, as are the
 * owners' decisions (`application.decide`): no agent applies, declines or accepts anyone. The
 * owners' reads (`application.read`) are open to their own Claude Code too (#96), which helps
 * them review the applications and keeps notes on them (`ApplicantNoteService`).
 */
export class ApplicationService {
  readonly #deps: ApplicationServiceDeps;

  constructor(deps: ApplicationServiceDeps) {
    this.#deps = deps;
  }

  // --- Applicants --------------------------------------------------------------------------------

  /**
   * Plans an upload for an application to the project whose page `token` opens: a pending file of
   * the actor's, and a URL to send it to, as for a project's files. The actor's files waiting to
   * go in an application hold at most `MAX_APPLICATION_FILES` and `APPLICATION_FILES_BYTES`.
   *
   * @throws NotFound `page_not_found`
   * @throws Forbidden `agent_not_allowed`
   * @throws Conflict `already_member`
   * @throws Validation `asset_invalid`, `video_not_allowed` among its reasons
   * @throws InvalidState `application_files_full` or `project_done`
   * @throws ExternalService `storage_unavailable`
   */
  async requestUpload(actor: Actor, token: string, input: UploadInput): Promise<UploadTicket> {
    assertWebActor(actor);
    const plan = planApplicationUpload(input);
    const { unitOfWork, assets, storage, ids, clock, logger } = this.#deps;
    const ticket = await unitOfWork.run(async () => {
      const project = await this.#lockOpenPage(token);
      await this.#assertMayApplyTo(project, actor);
      const waiting = await assets.waitingApplicationFiles(project.id, actor.userId);
      assertApplicationRoom(
        waiting.map((file) => ({ size: file.file?.size ?? 0 })),
        plan.size,
      );
      const now = clock.now();
      const asset = pendingApplicationFile(
        plan,
        { id: ids.next(), projectId: project.id, now },
        actor,
      );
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
      {
        projectId: ticket.asset.projectId,
        assetId: ticket.asset.id,
        size: plan.size,
        mediaType: plan.mediaType,
      },
      'application upload requested',
    );
    return ticket;
  }

  /**
   * Completes one of the actor's uploads for an application once the file is in storage, checked
   * as a project's files are. Completing a file that is ready already returns it.
   *
   * @throws NotFound `page_not_found`, or `asset_not_found` for anyone else's file
   * @throws Forbidden `agent_not_allowed`
   * @throws InvalidState `upload_missing` or `upload_expired`
   * @throws Validation `upload_mismatch`
   * @throws ExternalService `storage_unavailable`
   */
  async completeUpload(actor: Actor, token: string, assetId: string): Promise<Asset> {
    assertWebActor(actor);
    const { unitOfWork, assets, storage, clock, logger } = this.#deps;
    // Read and checked before the lock: storage may be slow, and the lock is the project's.
    const project = await this.#openPage(token);
    const found = await this.#ownFile(project.id, actor, assetId);
    if (found.status === 'ready') return found;
    assertUploadOpen(found, clock.now());
    await checkStoredFile(storage, logger, found);

    const result = await unitOfWork.run(async () => {
      const locked = await this.#lockOpenPage(token);
      const asset = await this.#ownFile(locked.id, actor, assetId);
      if (asset.status === 'ready') return { asset, completed: false };
      assertUploadOpen(asset, clock.now());
      const ready = readyFile(asset, clock.now());
      await assets.update(ready);
      return { asset: ready, completed: true };
    });
    if (result.completed) {
      logger.info({ projectId: project.id, assetId }, 'application upload completed');
    }
    return result.asset;
  }

  /**
   * Applies for an open role of the project whose page `token` opens. The files named go in with
   * the application. A `ref` that is a current member's code credits them with bringing the
   * applicant; any other is dropped, and the application still goes in. The owners hear of it.
   *
   * @throws NotFound `page_not_found`, or `role_not_found` for a role that isn't open
   * @throws Forbidden `agent_not_allowed`
   * @throws Conflict `already_member`, or `application_exists` while the actor has an open
   *   application to the project
   * @throws Validation `application_invalid`
   * @throws Quota `too_many_applications`
   * @throws InvalidState `project_done` or `project_cancelled`
   */
  async apply(
    actor: Actor,
    token: string,
    input: ApplicationInput,
  ): Promise<OwnApplicationDetails> {
    assertWebActor(actor);
    const { unitOfWork, applications, assets, memberships, roles, events, ids, clock, logger } =
      this.#deps;
    const result = await unitOfWork.run(async () => {
      const project = await this.#lockOpenPage(token);
      const role = isUuid(input.roleId) ? await roles.get(project.id, input.roleId) : null;
      if (role?.status !== 'open') throw roleNotFound();
      await this.#assertMayApplyTo(project, actor);
      if ((await applications.openOf(project.id, actor.userId)) !== null) {
        throw applicationExists();
      }
      const checked = checkApplication(role, input);
      const now = clock.now();
      const since = new Date(now.getTime() - APPLICATION_WINDOW_MS);
      assertMayApply(await applications.appliedSince(actor.userId, since), now);
      assertApplicationFiles(
        checked.assetIds,
        await assets.waitingApplicationFiles(project.id, actor.userId),
      );
      const code = parseRefCode(input.ref);
      const referrer = code === null ? null : await memberships.getByRefCode(project.id, code);

      const application = newApplication(checked, {
        id: ids.next(),
        projectId: project.id,
        roleId: role.id,
        applicantId: actor.userId,
        referredBy: referrer?.id ?? null,
        now,
      });
      await applications.insert(application);
      await assets.attachToApplication(application, checked.assetIds);
      await events.record({
        type: 'application.submitted',
        projectId: project.id,
        actor,
        audience: { kind: 'owners' },
        payload: applicationPayload(application, role),
      });
      return {
        application,
        projectTitle: project.title,
        roleTitle: role.title,
        files: await assets.applicationFiles(application.id),
      };
    });
    logger.info(
      { projectId: result.application.projectId, applicationId: result.application.id },
      'application submitted',
    );
    return result;
  }

  /**
   * The actor's own applications, to every project, newest first.
   *
   * @throws Forbidden `agent_not_allowed`
   * @throws Validation `invalid_cursor`
   */
  async listOwn(actor: Actor, input: OwnApplicationsInput = {}): Promise<Page<OwnApplication>> {
    assertWebActor(actor);
    const page = pageRequest(input);
    const before = page.after === null ? null : timePosition(page.after);
    const rows = await this.#deps.applications.listOf(actor.userId, {
      before,
      limit: page.limit,
    });
    const { items, nextCursor } = toPage(rows, page.limit, timeCursor);
    return { items: await this.#own(items), nextCursor };
  }

  /**
   * One of the actor's own applications, with the files they sent.
   *
   * @throws NotFound `application_not_found`, for anyone else's too
   * @throws Forbidden `agent_not_allowed`
   */
  async getOwn(actor: Actor, applicationId: string): Promise<OwnApplicationDetails> {
    assertWebActor(actor);
    return this.#ownDetails(await this.#ownApplication(actor, applicationId));
  }

  /**
   * Withdraws one of the actor's open applications; one withdrawn already is returned as it is.
   * The owners hear of it.
   *
   * @throws NotFound `application_not_found`, for anyone else's too
   * @throws Forbidden `agent_not_allowed`
   * @throws InvalidState `application_closed` once it was accepted or declined
   */
  async withdraw(actor: Actor, applicationId: string): Promise<OwnApplicationDetails> {
    assertWebActor(actor);
    const { unitOfWork, applications, projects, roles, events, clock, logger } = this.#deps;
    const found = await this.#ownApplication(actor, applicationId);
    const result = await unitOfWork.run(async () => {
      await projects.getForUpdate(found.projectId);
      const application = await this.#ownApplication(actor, applicationId);
      const changed = withdrawn(application, clock.now());
      if (changed === null) return { application, changed: false };
      await applications.update(changed);
      const role = await roles.get(changed.projectId, changed.roleId);
      await events.record({
        type: 'application.withdrawn',
        projectId: changed.projectId,
        actor,
        audience: { kind: 'owners' },
        payload: applicationPayload(changed, role),
      });
      return { application: changed, changed: true };
    });
    if (result.changed) {
      logger.info({ projectId: found.projectId, applicationId }, 'application withdrawn');
    }
    return this.#ownDetails(result.application);
  }

  /**
   * What goes with a deleted account (#58): each open application is withdrawn, its owners told as
   * if the applicant withdrew it, and the files sent with it are deleted. Decided applications go
   * with the sweep, `DECIDED_APPLICATION_RETENTION_MS` after their decision, and files uploaded
   * but never sent within `UNUSED_APPLICATION_FILE_TTL_MS`. In the caller's unit, locking each
   * project in id order.
   */
  async forgetApplicant(userId: string): Promise<void> {
    const { applications, assets, projects, roles, events, clock, logger } = this.#deps;
    const open = (await applications.listOf(userId, { before: null, limit: EVERY_APPLICATION }))
      .filter(({ status }) => status === 'open')
      .sort((a, b) => (a.projectId < b.projectId ? -1 : a.projectId > b.projectId ? 1 : 0));
    for (const { id, projectId } of open) {
      await projects.getForUpdate(projectId);
      const application = await applications.get(id);
      if (application?.status !== 'open') continue;
      const changed = withdrawn(application, clock.now())!;
      await applications.update(changed);
      const role = await roles.get(projectId, changed.roleId);
      await events.record({
        type: 'application.withdrawn',
        projectId,
        actor: systemActor(userId),
        audience: { kind: 'owners' },
        payload: applicationPayload(changed, role),
      });
      for (const file of await assets.applicationFiles(id)) await assets.delete(projectId, file.id);
      logger.info({ projectId, applicationId: id }, 'application withdrawn: account deleted');
    }
  }

  /**
   * A URL to download a file the actor sent with one of their applications.
   *
   * @throws NotFound `application_not_found` or `asset_not_found`
   * @throws Forbidden `agent_not_allowed`
   * @throws ExternalService `storage_unavailable`
   */
  async downloadOwn(actor: Actor, applicationId: string, assetId: string): Promise<Download> {
    assertWebActor(actor);
    const application = await this.#ownApplication(actor, applicationId);
    return this.#download(actor, application, assetId);
  }

  // --- Owners ------------------------------------------------------------------------------------

  /**
   * A page of the project's applications, newest first, of one role or status or all.
   *
   * @throws NotFound `project_not_found`
   * @throws Forbidden `not_allowed` for anyone but an owner, and their own Claude Code
   * @throws Validation `invalid_cursor`
   */
  async list(
    actor: Actor,
    projectId: string,
    input: ApplicationsInput = {},
  ): Promise<Page<ApplicationReview>> {
    const { authz, applications } = this.#deps;
    await authz.require(actor, projectId, 'application.read');
    const page = pageRequest(input);
    const before = page.after === null ? null : timePosition(page.after);
    const rows = await applications.list(projectId, {
      roleId: input.roleId ?? null,
      status: input.status ?? null,
      before,
      limit: page.limit,
    });
    const { items, nextCursor } = toPage(rows, page.limit, timeCursor);
    return { items: await this.#reviews(projectId, items), nextCursor };
  }

  /**
   * One of the project's applications, with the files the applicant sent.
   *
   * @throws NotFound `project_not_found` or `application_not_found`
   * @throws Forbidden `not_allowed` for anyone but an owner, and their own Claude Code
   */
  async get(
    actor: Actor,
    projectId: string,
    applicationId: string,
  ): Promise<ApplicationReviewDetails> {
    await this.#deps.authz.require(actor, projectId, 'application.read');
    return this.#reviewDetails(await this.#inProject(projectId, applicationId));
  }

  /**
   * Declines one of the project's open applications, with a message to the applicant if the owner
   * writes one; one declined already is returned as it is. The applicant hears that they weren't
   * picked, and the message.
   *
   * @throws NotFound `project_not_found` or `application_not_found`
   * @throws Forbidden `not_allowed` for a member, `agent_not_allowed` for an agent
   * @throws Validation `decline_invalid`
   * @throws InvalidState `application_closed` once it was accepted or withdrawn, or
   *   `project_done`
   */
  async decline(
    actor: Actor,
    projectId: string,
    applicationId: string,
    input: DeclineInput = {},
  ): Promise<ApplicationReviewDetails> {
    const { unitOfWork, authz, applications, roles, events, clock, logger } = this.#deps;
    const result = await unitOfWork.run(async () => {
      await authz.require(actor, projectId, 'application.decide', { forUpdate: true });
      const application = await this.#inProject(projectId, applicationId);
      const changed = declined(application, input.message, actor.userId, clock.now());
      if (changed === null) return { application, changed: false };
      await applications.update(changed);
      const role = await roles.get(projectId, changed.roleId);
      await events.record({
        type: 'application.declined',
        projectId,
        actor,
        audience: { kind: 'owners' },
        payload: applicationPayload(changed, role),
      });
      return { application: changed, changed: true };
    });
    if (result.changed) logger.info({ projectId, applicationId }, 'application declined');
    return this.#reviewDetails(result.application);
  }

  /**
   * Accepts an open application (#94): in one unit, its applicant joins the project as a joining
   * member, picked for the role they applied for, and is told. They see the plan and the work
   * once an agreement that names them is in force; the open terms, which no longer name everyone,
   * are cancelled. Filling the role's last slot closes it. A closed role with a slot left still
   * takes the people who applied before it closed. Accepting an accepted application changes
   * nothing.
   *
   * @throws NotFound `project_not_found`, `application_not_found` or `role_not_found`
   * @throws Forbidden `not_allowed` for a member, `agent_not_allowed` for an agent
   * @throws InvalidState `application_closed` once declined or withdrawn, `applicant_gone`, or
   *   `project_done`
   * @throws Conflict `already_member`, `project_full` or `role_full`
   */
  async accept(
    actor: Actor,
    projectId: string,
    applicationId: string,
  ): Promise<ApplicationReviewDetails> {
    const { unitOfWork, authz, applications, memberships, roles, users, events, clock, logger } =
      this.#deps;
    const result = await unitOfWork.run(async () => {
      // The project's lock: two owners accepting into the last slot fill it once.
      await authz.require(actor, projectId, 'application.decide', { forUpdate: true });
      const application = await this.#inProject(projectId, applicationId);
      const now = clock.now();
      const changed = accepted(application, actor.userId, now);
      if (changed === null) return { application, changed: false };
      const { applicantId } = application;
      const applicant = await users.get(applicantId);
      if (applicant === null || applicant.deletedAt !== null) throw applicantGone();
      if ((await memberships.get(projectId, applicantId)) !== null) throw applicantInProject();
      if ((await memberships.count(projectId)) >= MAX_MEMBERS) throw projectFull();
      const role = await roles.get(projectId, application.roleId);
      if (role === null) throw roleNotFound();
      const current = await memberships.list(projectId);
      const left = slotsLeft(
        role,
        current.map(({ membership }) => membership),
      );
      assertSlotLeft(left);

      const membership = await this.#join(projectId, applicantId, role.id, now);
      await applications.update(changed);
      await this.#deps.proposals.cancelOpen(projectId, actor, 'member_joined');
      await events.record({
        type: 'application.accepted',
        projectId,
        actor,
        audience: { kind: 'owners' },
        payload: applicationPayload(changed, role),
      });
      await events.record({
        type: 'member.joining',
        projectId,
        actor,
        audience: { kind: 'everyone' },
        payload: {
          membershipId: membership.id,
          userId: applicantId,
          applicationId,
          roleId: role.id,
        },
      });
      if (left === 1 && role.status === 'open') {
        await roles.update(withStatus(role, 'closed', now));
        await events.record({
          type: 'role.closed',
          projectId,
          actor,
          audience: { kind: 'everyone' },
          payload: { roleId: role.id, title: role.title },
        });
      }
      return { application: changed, changed: true };
    });
    if (result.changed) logger.info({ projectId, applicationId }, 'application accepted');
    return this.#reviewDetails(result.application);
  }

  /**
   * A URL to download a file sent with one of the project's applications, for
   * `DOWNLOAD_URL_TTL_MS`.
   *
   * @throws NotFound `project_not_found`, `application_not_found` or `asset_not_found`
   * @throws Forbidden `not_allowed` for anyone but an owner, and their own Claude Code
   * @throws ExternalService `storage_unavailable`
   */
  async download(
    actor: Actor,
    projectId: string,
    applicationId: string,
    assetId: string,
  ): Promise<Download> {
    await this.#deps.authz.require(actor, projectId, 'application.read');
    const application = await this.#inProject(projectId, applicationId);
    return this.#download(actor, application, assetId);
  }

  // --- Helpers -----------------------------------------------------------------------------------

  /**
   * Puts an accepted applicant in the project as a joining member (#94), on their old row if
   * they were in it before.
   */
  async #join(projectId: string, userId: string, roleId: string, now: Date) {
    const { memberships, ids, refCodes } = this.#deps;
    const previous = await memberships.getIncludingEnded(projectId, userId);
    const fresh = () => ({ id: ids.next(), projectId, userId, refCode: refCodes.next() });
    const membership = joiningMembership(previous, fresh, roleId, now);
    await (previous === null ? memberships.insert(membership) : memberships.update(membership));
    return membership;
  }

  /**
   * The project an open page's link leads to.
   *
   * @throws NotFound `page_not_found` for a draft, closed, rotated or unknown page, alike
   */
  async #openPage(token: string): Promise<Project> {
    const project = isPageToken(token) ? await this.#deps.projects.getByPageToken(token) : null;
    if (project?.pageStatus !== 'open') throw pageNotFound();
    return project;
  }

  /**
   * The same, locked until the unit ends, and checked again under the lock: the page could have
   * closed, or its link changed, in between.
   *
   * @throws NotFound `page_not_found`
   */
  async #lockOpenPage(token: string): Promise<Project> {
    const found = await this.#openPage(token);
    const project = await this.#deps.projects.getForUpdate(found.id);
    if (project?.pageStatus !== 'open' || project.pageToken !== token) throw pageNotFound();
    return project;
  }

  /**
   * Refuses someone who can't apply to the project: a current member, or anyone once it is done or
   * cancelled.
   *
   * @throws Conflict `already_member`
   * @throws InvalidState `project_done` or `project_cancelled`
   */
  async #assertMayApplyTo(project: Project, actor: Actor): Promise<void> {
    if (projectEnded(project.status)) throw projectEndedError(project.status);
    if ((await this.#deps.memberships.get(project.id, actor.userId)) !== null) {
      throw alreadyMember();
    }
  }

  /** @throws NotFound `asset_not_found`, for anyone else's file too */
  async #ownFile(projectId: string, actor: Actor, assetId: string): Promise<Asset> {
    const file = isUuid(assetId)
      ? await this.#deps.assets.getApplicationFile(projectId, assetId)
      : null;
    if (file?.addedBy !== actor.userId) throw assetNotFound();
    return file;
  }

  /** @throws NotFound `application_not_found`, for anyone else's too */
  async #ownApplication(actor: Actor, applicationId: string): Promise<Application> {
    const application = isUuid(applicationId)
      ? await this.#deps.applications.get(applicationId)
      : null;
    if (application?.applicantId !== actor.userId) throw applicationNotFound();
    return application;
  }

  /** @throws NotFound `application_not_found` */
  async #inProject(projectId: string, applicationId: string): Promise<Application> {
    const application = isUuid(applicationId)
      ? await this.#deps.applications.get(applicationId)
      : null;
    if (application?.projectId !== projectId) throw applicationNotFound();
    return application;
  }

  /** @throws NotFound `asset_not_found` for a file that isn't the application's */
  async #download(actor: Actor, application: Application, assetId: string): Promise<Download> {
    const { assets, storage, clock, logger } = this.#deps;
    const files = await assets.applicationFiles(application.id);
    const file = files.find(({ id }) => id === assetId);
    if (file === undefined) throw assetNotFound();
    const download = await signDownload(storage, file, clock.now());
    logger.info(
      { projectId: application.projectId, applicationId: application.id, assetId },
      'application file download signed',
    );
    return download;
  }

  /** The applicant's view of their applications: each with its project's and role's titles. */
  async #own(applications: readonly Application[]): Promise<OwnApplication[]> {
    const { projects, roles } = this.#deps;
    const projectIds = [...new Set(applications.map(({ projectId }) => projectId))];
    const [found, roleLists] = await Promise.all([
      projects.getMany(projectIds),
      Promise.all(projectIds.map((projectId) => roles.list(projectId))),
    ]);
    const titles = new Map(found.map((project) => [project.id, project.title]));
    const roleTitles = new Map(roleLists.flat().map((role) => [role.id, role.title]));
    return applications.map((application) => ({
      application,
      projectTitle: titles.get(application.projectId) ?? '',
      roleTitle: roleTitles.get(application.roleId) ?? '',
    }));
  }

  async #ownDetails(application: Application): Promise<OwnApplicationDetails> {
    const [[own], files] = await Promise.all([
      this.#own([application]),
      this.#deps.assets.applicationFiles(application.id),
    ]);
    return { ...own!, files };
  }

  /** The owners' view of the project's applications: who applied, for what, and who brought them. */
  async #reviews(
    projectId: string,
    applications: readonly Application[],
  ): Promise<ApplicationReview[]> {
    const { users, memberships, roles, assets } = this.#deps;
    const [applicants, members, projectRoles, fileCounts] = await Promise.all([
      users.getMany([...new Set(applications.map(({ applicantId }) => applicantId))]),
      memberships.list(projectId),
      roles.list(projectId),
      assets.applicationFileCounts(applications.map(({ id }) => id)),
    ]);
    const people = new Map<string, User>(applicants.map((user) => [user.id, user]));
    const referrers = new Map(
      members.map(({ membership, user }) => [
        membership.id,
        { membershipId: membership.id, userId: user.id, displayName: user.displayName },
      ]),
    );
    const roleTitles = new Map(projectRoles.map((role) => [role.id, role.title]));
    return applications.flatMap((application) => {
      const person = people.get(application.applicantId);
      // People are anonymized, never deleted, so every applicant is found.
      if (person === undefined) return [];
      return [
        {
          application,
          roleTitle: roleTitles.get(application.roleId) ?? '',
          applicant: applicantOf(person, application),
          referrer:
            application.referredBy === null
              ? null
              : (referrers.get(application.referredBy) ?? null),
          fileCount: fileCounts.get(application.id) ?? 0,
        },
      ];
    });
  }

  async #reviewDetails(application: Application): Promise<ApplicationReviewDetails> {
    const [[review], files] = await Promise.all([
      this.#reviews(application.projectId, [application]),
      this.#deps.assets.applicationFiles(application.id),
    ]);
    return { ...review!, files };
  }
}
