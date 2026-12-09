import {
  closePage,
  openPage,
  type PageStatus,
  type Project,
  type ProjectPage,
  rotatePage,
} from '../domain/projects.js';
import { type PageVisitCount, VISIT_HISTORY_DAYS } from '../domain/public-pages.js';
import { addDays, localTime } from '../domain/timezones.js';
import type { Actor } from '../domain/users.js';
import type { Clock } from '../ports/clock.js';
import type { Logger } from '../ports/logger.js';
import type { PageVisitRepository } from '../repositories/page-visits.js';
import type { ProjectRepository } from '../repositories/projects.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { Authz } from './authz.js';
import type { EventRecorder, NewEvent } from './events.js';
import { newPageToken, pitchRecorded } from './pitch.js';

export interface ProjectPageServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly projects: ProjectRepository;
  readonly visits: PageVisitRepository;
  readonly authz: Authz;
  readonly events: EventRecorder;
  readonly clock: Clock;
  readonly logger: Logger;
  /** The web app's address, which the page's link is on. */
  readonly webUrl: string;
}

/** The project page as its owners see it (#90). */
export interface PageView {
  readonly status: PageStatus;
  /** The link to share, with its token: null until the page is first opened. */
  readonly url: string | null;
  /** When it was last opened; null while it is a draft. */
  readonly openedAt: Date | null;
  /** When it was closed; null unless it is closed. */
  readonly closedAt: Date | null;
}

/** The page's visits for its owners (#92): each day's count by member, over `VISIT_HISTORY_DAYS`. */
export interface PageVisitsView {
  /** The first day counted, `YYYY-MM-DD` in the project's time zone. */
  readonly from: string;
  /** Today, there. */
  readonly to: string;
  /** Days and members with visits: the newest day first, and within a day nobody's first. */
  readonly items: readonly PageVisitCount[];
}

type PageChange = 'opened' | 'closed' | 'rotated';

/**
 * The unlisted project page (#90): where the pitch video and the description reach people, through
 * a link the organizer shares on their own channels. Owners see the link, and open, close and
 * rotate it; agents never do. Opening records the pitch's fingerprint in the project's history.
 * Once the project is done, owners can still close the page or rotate its link, but not open it.
 * The token is never logged, nor put in an event.
 */
export class ProjectPageService {
  readonly #deps: ProjectPageServiceDeps;

  constructor(deps: ProjectPageServiceDeps) {
    this.#deps = deps;
  }

  /**
   * The page's state and link.
   *
   * @throws NotFound, Forbidden or InvalidState from `Authz`
   */
  async get(actor: Actor, projectId: string): Promise<PageView> {
    const { project } = await this.#deps.authz.require(actor, projectId, 'page.read');
    return this.#view(project);
  }

  /**
   * How many people opened the page each day lately, and whose link brought them (#92).
   *
   * @throws NotFound, Forbidden or InvalidState from `Authz`
   */
  async visits(actor: Actor, projectId: string): Promise<PageVisitsView> {
    const { authz, visits, clock } = this.#deps;
    const { project } = await authz.require(actor, projectId, 'page.read');
    const to = localTime(clock.now(), project.timezone).day;
    const from = addDays(to, 1 - VISIT_HISTORY_DAYS);
    return { from, to, items: await visits.list(projectId, from) };
  }

  /**
   * Opens the page: the first time with a new token, later with the one it has. Each opening
   * records the pitch's fingerprint. Opening an open page changes nothing.
   *
   * @throws Validation `page_needs_description` without a description
   * @throws NotFound, Forbidden or InvalidState from `Authz`
   */
  open(actor: Actor, projectId: string): Promise<PageView> {
    return this.#change(actor, projectId, 'page.open', 'opened', (project, at) =>
      openPage(project, at, newPageToken()),
    );
  }

  /**
   * Closes the page: its link stops working until it is opened again. Closing a closed page
   * changes nothing.
   *
   * @throws InvalidState `page_not_opened` for a page never opened
   * @throws NotFound, Forbidden or InvalidState from `Authz`
   */
  close(actor: Actor, projectId: string): Promise<PageView> {
    return this.#change(actor, projectId, 'page.close', 'closed', (project, at) =>
      closePage(project, at),
    );
  }

  /**
   * Gives the page a new token, so the old link stops working at once.
   *
   * @throws InvalidState `page_not_opened` for a page never opened, which has no link
   * @throws NotFound, Forbidden or InvalidState from `Authz`
   */
  rotate(actor: Actor, projectId: string): Promise<PageView> {
    return this.#change(actor, projectId, 'page.close', 'rotated', (project) =>
      rotatePage(project, newPageToken()),
    );
  }

  /**
   * Changes the page under a lock on the project. The page is not one of the project's fields, so
   * neither the project's version nor its updatedAt moves: an owner's If-Match stays good.
   */
  async #change(
    actor: Actor,
    projectId: string,
    action: 'page.open' | 'page.close',
    change: PageChange,
    next: (project: Project, at: Date) => ProjectPage,
  ): Promise<PageView> {
    const { unitOfWork, authz, projects, events, clock, logger } = this.#deps;
    const { view, changed } = await unitOfWork.run(async () => {
      const { project } = await authz.require(actor, projectId, action, { forUpdate: true });
      const page = next(project, clock.now());
      if (samePage(page, project)) return { view: this.#view(project), changed: false };
      const updated: Project = { ...project, ...page };
      await projects.update(updated);
      const recorded: NewEvent[] = [
        {
          type: `project.page_${change}`,
          projectId,
          actor,
          audience: { kind: 'members' },
        },
      ];
      if (change === 'opened') recorded.push(pitchRecorded(updated, actor));
      await events.record(...recorded);
      return { view: this.#view(updated), changed: true };
    });
    if (changed) logger.info({ projectId }, `project page ${change}`);
    return view;
  }

  #view(project: Project): PageView {
    return {
      status: project.pageStatus,
      url: project.pageToken === null ? null : `${this.#deps.webUrl}/p/${project.pageToken}`,
      openedAt: project.pageOpenedAt,
      closedAt: project.pageClosedAt,
    };
  }
}

function samePage(a: ProjectPage, b: ProjectPage): boolean {
  return (
    a.pageStatus === b.pageStatus &&
    a.pageToken === b.pageToken &&
    a.pageOpenedAt?.getTime() === b.pageOpenedAt?.getTime() &&
    a.pageClosedAt?.getTime() === b.pageClosedAt?.getTime()
  );
}
