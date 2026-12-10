import {
  type ApplicantNote,
  ownApplication,
  parseApplicantNoteBody,
} from '../domain/applicant-notes.js';
import { type Application, applicationNotFound } from '../domain/applications.js';
import { isUuid } from '../domain/ids.js';
import { type Page, pageRequest, timeCursor, timePosition, toPage } from '../domain/pagination.js';
import type { Actor, User } from '../domain/users.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { Logger } from '../ports/logger.js';
import type { ApplicantNoteRepository } from '../repositories/applicant-notes.js';
import type { ApplicationRepository } from '../repositories/applications.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { UserRepository } from '../repositories/users.js';
import type { Authz } from './authz.js';
import type { EventRecorder } from './events.js';

export interface ApplicantNoteServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly authz: Authz;
  readonly notes: ApplicantNoteRepository;
  readonly applications: ApplicationRepository;
  readonly users: UserRepository;
  readonly events: EventRecorder;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  readonly logger: Logger;
}

/** A note and its author; null for an account that no longer exists. */
export interface ApplicantNoteView {
  readonly note: ApplicantNote;
  readonly author: User | null;
}

export interface ApplicantNoteInput {
  /** Markdown. */
  readonly body: string;
}

export interface ApplicantNotesInput {
  readonly limit?: number;
  readonly cursor?: string | null;
}

/**
 * Notes on applicants (#96): what the project's owners, by hand or through their own Claude Code,
 * make of its applications while they pick the team. Only owners read and write them
 * (`application.read` and `application.note`), and nobody those on their own application. They
 * notify nobody.
 */
export class ApplicantNoteService {
  readonly #deps: ApplicantNoteServiceDeps;

  constructor(deps: ApplicantNoteServiceDeps) {
    this.#deps = deps;
  }

  /**
   * Adds a note to one of the project's applications, as its author wrote it, whatever the
   * application's status.
   *
   * @throws NotFound `project_not_found` or `application_not_found`
   * @throws Forbidden `not_allowed` for anyone but an owner, or `own_application`
   * @throws Validation `note_invalid`
   * @throws InvalidState `project_done`
   */
  async add(
    actor: Actor,
    projectId: string,
    applicationId: string,
    input: ApplicantNoteInput,
  ): Promise<ApplicantNoteView> {
    const body = parseApplicantNoteBody(input.body);
    const { unitOfWork, authz, notes, users, events, ids, clock, logger } = this.#deps;
    const note = await unitOfWork.run(async () => {
      await authz.require(actor, projectId, 'application.note', { forUpdate: true });
      const application = await this.#reviewable(actor, projectId, applicationId);
      const added: ApplicantNote = {
        id: ids.next(),
        projectId,
        applicationId: application.id,
        authorId: actor.userId,
        body,
        via: actor.via,
        createdAt: clock.now(),
      };
      await notes.insert(added);
      await events.record({
        type: 'applicant_note.added',
        projectId,
        actor,
        audience: { kind: 'owners' },
        payload: {
          noteId: added.id,
          applicationId: application.id,
          applicantId: application.applicantId,
        },
      });
      return added;
    });
    logger.info({ projectId, applicationId, noteId: note.id }, 'applicant note added');
    return { note, author: await users.get(actor.userId) };
  }

  /**
   * A page of the notes on one of the project's applications, newest first.
   *
   * @throws NotFound `project_not_found` or `application_not_found`
   * @throws Forbidden `not_allowed` for anyone but an owner, or `own_application`
   * @throws Validation `invalid_cursor`
   */
  async list(
    actor: Actor,
    projectId: string,
    applicationId: string,
    input: ApplicantNotesInput = {},
  ): Promise<Page<ApplicantNoteView>> {
    const { authz, notes, users } = this.#deps;
    await authz.require(actor, projectId, 'application.read');
    const application = await this.#reviewable(actor, projectId, applicationId);
    const page = pageRequest(input);
    const rows = await notes.list(application.id, {
      before: page.after === null ? null : timePosition(page.after),
      limit: page.limit,
    });
    const listed = toPage(rows, page.limit, timeCursor);
    const authorIds = [...new Set(listed.items.map(({ authorId }) => authorId))];
    const authors = authorIds.length === 0 ? [] : await users.getMany(authorIds);
    const byId = new Map(authors.map((user) => [user.id, user]));
    return {
      ...listed,
      items: listed.items.map((note) => ({ note, author: byId.get(note.authorId) ?? null })),
    };
  }

  /**
   * One of the project's applications, which the actor may keep notes on: anyone else's.
   *
   * @throws NotFound `application_not_found`
   * @throws Forbidden `own_application`
   */
  async #reviewable(actor: Actor, projectId: string, applicationId: string): Promise<Application> {
    const application = isUuid(applicationId)
      ? await this.#deps.applications.get(applicationId)
      : null;
    if (application?.projectId !== projectId) throw applicationNotFound();
    if (application.applicantId === actor.userId) throw ownApplication();
    return application;
  }
}
