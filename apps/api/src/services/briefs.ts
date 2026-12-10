import {
  type Brief,
  type BriefFacts,
  FIRST_BRIEF_LOOKBACK_MS,
  isQuiet,
  renderBrief,
  templateSummary,
} from '../domain/briefs.js';
import { Quota } from '../domain/errors.js';
import { type Page, pageRequest, timeCursor, timePosition, toPage } from '../domain/pagination.js';
import { type Project, projectEnded } from '../domain/projects.js';
import { type LocalTime, localTime } from '../domain/timezones.js';
import type { Actor } from '../domain/users.js';
import { type BriefDraft, type BriefWriter, BriefWriterFailed } from '../ports/brief-writer.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { JobQueue } from '../ports/jobs.js';
import type { Logger } from '../ports/logger.js';
import type { RateLimitStore } from '../ports/rate-limit.js';
import type { BriefRepository } from '../repositories/briefs.js';
import type { MembershipRepository, ProjectRepository } from '../repositories/projects.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { Authz } from './authz.js';
import type { BriefFactsService } from './brief-facts.js';
import type { ChatService } from './chat.js';

/** The queue of the job that writes and posts a brief. */
export const WRITE_BRIEF_QUEUE = 'brief.write';
/** Briefs a project's owners may ask for in a day (UTC), besides the daily one. */
export const BRIEF_REQUESTS_PER_DAY = 5;
/**
 * A project's daily brief is due in its morning: from 08:00 until noon in its time zone. A morning
 * missed, as when no worker ran, is skipped; the next brief counts the work done since.
 */
export const DAILY_BRIEF_HOURS = { from: 8, until: 12 } as const;

const DAY_MS = 24 * 60 * 60_000;

/** What a brief job writes: a project's daily brief for its day, or one an owner asked for. */
export type BriefJob =
  | { readonly kind: 'daily'; readonly projectId: string; readonly day: string }
  | {
      readonly kind: 'on_demand';
      readonly projectId: string;
      readonly briefId: string;
      readonly requestedBy: string;
    };

export interface BriefsInput {
  readonly limit?: number;
  readonly cursor?: string | null;
}

export interface BriefServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly authz: Authz;
  readonly briefs: BriefRepository;
  readonly projects: ProjectRepository;
  readonly memberships: MembershipRepository;
  readonly facts: BriefFactsService;
  /** The template's, or Claude's when Troupe has an Anthropic API key. */
  readonly writer: BriefWriter;
  readonly chat: ChatService;
  readonly jobs: JobQueue;
  /** Counts the briefs owners ask for. */
  readonly rateLimits: RateLimitStore;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  readonly logger: Logger;
}

/**
 * The project agent (#31): each morning, and when an owner asks, it gathers a project's facts,
 * has them put into words, and posts the brief in the project's channel as Troupe. Briefs are
 * written in the background, by the `brief.write` job; the writer runs outside any unit of work,
 * and when it fails, the template words the summary. A brief names nobody, so it notifies nobody.
 */
export class BriefService {
  readonly #deps: BriefServiceDeps;

  constructor(deps: BriefServiceDeps) {
    this.#deps = deps;
  }

  /**
   * Asks for a brief now, besides the daily one. It is written in the background and posted in
   * the project's channel; this returns its id at once. A project's owners may ask
   * `BRIEF_REQUESTS_PER_DAY` times a day between them.
   *
   * @throws NotFound `project_not_found`
   * @throws Forbidden `agent_not_allowed` or `not_allowed`, for anyone but an owner in the web app
   * @throws InvalidState `project_done`
   * @throws Quota `brief_quota`, with the seconds until the next day starts (UTC)
   */
  async request(actor: Actor, projectId: string): Promise<{ readonly briefId: string }> {
    const { authz, rateLimits, jobs, ids, clock, logger } = this.#deps;
    await authz.require(actor, projectId, 'brief.create');
    const now = clock.now();
    const { count, resetAt } = await rateLimits.hit(`brief:${projectId}`, DAY_MS, now);
    if (count > BRIEF_REQUESTS_PER_DAY) {
      throw new Quota(
        'brief_quota',
        `A project can ask for ${String(BRIEF_REQUESTS_PER_DAY)} briefs a day. Try again tomorrow.`,
        Math.max(1, Math.ceil((resetAt.getTime() - now.getTime()) / 1000)),
      );
    }
    const briefId = ids.next();
    const job: BriefJob = { kind: 'on_demand', projectId, briefId, requestedBy: actor.userId };
    await jobs.enqueue(WRITE_BRIEF_QUEUE, job, { key: `brief:${projectId}:${briefId}` });
    logger.info({ projectId, briefId }, 'brief requested');
    return { briefId };
  }

  /**
   * Enqueues the daily brief of each forming or active project in its morning
   * (`DAILY_BRIEF_HOURS`) that has none for its day yet. It runs every quarter of an hour; the
   * job's key, the project and its day, makes enqueuing the same brief again do nothing.
   */
  async sweep(): Promise<number> {
    const { briefs, jobs, clock, logger } = this.#deps;
    const now = clock.now();
    let enqueued = 0;
    for (const { projectId, timezone, lastDailyDay } of await briefs.listDailyCandidates()) {
      let local: LocalTime;
      try {
        local = localTime(now, timezone);
      } catch {
        logger.warn({ projectId }, 'no daily brief: the project has an unknown time zone');
        continue;
      }
      if (local.hour < DAILY_BRIEF_HOURS.from || local.hour >= DAILY_BRIEF_HOURS.until) continue;
      if (lastDailyDay !== null && lastDailyDay >= local.day) continue;
      const job: BriefJob = { kind: 'daily', projectId, day: local.day };
      const id = await jobs.enqueue(WRITE_BRIEF_QUEUE, job, {
        key: `brief:${projectId}:${local.day}`,
      });
      if (id !== null) enqueued += 1;
    }
    if (enqueued > 0) logger.info({ enqueued }, 'daily briefs enqueued');
    return enqueued;
  }

  /**
   * Writes a brief and posts it in the project's channel: the `brief.write` job. It counts work
   * done since the project's last brief (or in the last day, before its first). A daily brief
   * with nothing to say is kept, so its day is done, but not posted, and no model is asked.
   * Safe to run twice: a brief written already is not written again. Returns the brief this
   * call wrote, or null when it wrote none.
   */
  async write(job: BriefJob, signal: AbortSignal): Promise<Brief | null> {
    const { unitOfWork, briefs, projects, facts, chat, ids, clock, logger } = this.#deps;
    const { projectId } = job;
    const project = await projects.get(projectId);
    if (project === null || projectEnded(project.status)) return null;
    const written =
      job.kind === 'daily'
        ? await briefs.findDaily(projectId, job.day)
        : await briefs.get(projectId, job.briefId);
    if (written !== null) return null;

    const now = clock.now();
    const last = await briefs.latest(projectId);
    const since =
      last === null
        ? new Date(now.getTime() - FIRST_BRIEF_LOOKBACK_MS)
        : new Date(Math.min(last.createdAt.getTime(), now.getTime()));
    const day = job.kind === 'daily' ? job.day : localTime(now, project.timezone).day;
    const gathered = await facts.gather(projectId, day, since);
    const quiet = job.kind === 'daily' && isQuiet(gathered);
    const briefId = job.kind === 'daily' ? ids.next() : job.briefId;
    const draft = quiet
      ? templateDraft(gathered)
      : await this.#draft(gathered, signal, { projectId, briefId });
    const brief: Brief = {
      id: briefId,
      projectId,
      kind: job.kind,
      day,
      since,
      facts: gathered,
      summary: draft.summary,
      writer: draft.writer,
      model: draft.model,
      messageId: null,
      requestedBy: job.kind === 'daily' ? null : job.requestedBy,
      // When the facts were gathered: work done while the writer ran counts in the next brief.
      createdAt: now,
    };

    const kept = await unitOfWork.run(async () => {
      if (!(await briefs.insert(brief))) return null;
      if (quiet) return brief;
      const voice = brief.requestedBy ?? (await this.#owner(project));
      const posted = await chat.announce(
        { userId: voice },
        projectId,
        renderBrief({ kind: brief.kind, facts: gathered, summary: brief.summary }),
      );
      await briefs.setMessage(projectId, brief.id, posted.message.id);
      return { ...brief, messageId: posted.message.id };
    });
    if (kept !== null) {
      logger.info(
        { projectId, briefId, kind: brief.kind, writer: brief.writer, posted: !quiet },
        'brief written',
      );
    }
    return kept;
  }

  /**
   * A page of the project's briefs, newest first, quiet ones included.
   *
   * @throws NotFound `project_not_found`
   * @throws Validation `invalid_cursor`
   */
  async list(actor: Actor, projectId: string, input: BriefsInput = {}): Promise<Page<Brief>> {
    const { authz, briefs } = this.#deps;
    await authz.require(actor, projectId, 'workspace.read');
    const page = pageRequest(input);
    const rows = await briefs.list(projectId, {
      before: page.after === null ? null : timePosition(page.after),
      limit: page.limit,
    });
    return toPage(rows, page.limit, timeCursor);
  }

  /**
   * The project's newest brief, or null before its first.
   *
   * @throws NotFound `project_not_found`
   */
  async latest(actor: Actor, projectId: string): Promise<Brief | null> {
    const { authz, briefs } = this.#deps;
    await authz.require(actor, projectId, 'workspace.read');
    return briefs.latest(projectId);
  }

  /** The writer's summary, or the template's when the writer gives up. */
  async #draft(
    facts: BriefFacts,
    signal: AbortSignal,
    context: { readonly projectId: string; readonly briefId: string },
  ): Promise<BriefDraft> {
    try {
      return await this.#deps.writer.write(facts, signal);
    } catch (error) {
      if (!(error instanceof BriefWriterFailed)) throw error;
      this.#deps.logger.warn(
        { ...context, reason: error.reason, err: error.message },
        'brief writer gave up, so the template wrote the summary',
      );
      return templateDraft(facts);
    }
  }

  /**
   * Whom a daily brief is posted on behalf of, in its event: the project's earliest current
   * owner, or its creator should it have none.
   */
  async #owner(project: Project): Promise<string> {
    const members = await this.#deps.memberships.list(project.id);
    return (
      members.find(({ membership }) => membership.role === 'owner')?.user.id ?? project.createdBy
    );
  }
}

function templateDraft(facts: BriefFacts): BriefDraft {
  return { summary: templateSummary(facts), writer: 'template', model: null };
}
