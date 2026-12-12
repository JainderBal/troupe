import { type Credit, type CreditView, creditNotFound, shownCredit } from '../domain/credits.js';
import { isUuid } from '../domain/ids.js';
import {
  type CursorValue,
  invalidCursor,
  type Page,
  pageRequest,
  toPage,
} from '../domain/pagination.js';
import { memberLink } from '../domain/kits.js';
import { isIsoDate } from '../domain/terms.js';
import type { Actor } from '../domain/users.js';
import type { Clock } from '../ports/clock.js';
import type { Logger } from '../ports/logger.js';
import type { CreditPosition, CreditRepository } from '../repositories/credits.js';
import type { LedgerRepository } from '../repositories/ledger.js';
import type { ProjectRepository } from '../repositories/projects.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import { assertWebActor } from './authz.js';
import { type ProfileViewingDeps, visibleCreator } from './profile-viewing.js';

export interface CreditServiceDeps extends ProfileViewingDeps {
  readonly unitOfWork: UnitOfWork;
  readonly credits: CreditRepository;
  /** What each member's link brought, counted as the money page counts it (#41). */
  readonly ledger: Pick<LedgerRepository, 'referrals'>;
  /** Each credit's project, for its page while that is open (#194). */
  readonly projects: Pick<ProjectRepository, 'getMany'>;
  /** The web app's origin, where project pages live. */
  readonly webUrl: string;
  readonly clock: Clock;
  readonly logger: Logger;
}

export interface CreditPageInput {
  readonly cursor?: string | null;
  readonly limit?: number;
}

/**
 * Credits (#101), as profiles show them. Completing a project makes them (`CreditGranter`); here
 * people read them, whoever may see the profile (#89), and hide or show their own. The backers
 * and buyers each member's link brought are counted from the ledger each time, so later sales
 * count.
 */
export class CreditService {
  readonly #deps: CreditServiceDeps;

  constructor(deps: CreditServiceDeps) {
    this.#deps = deps;
  }

  /**
   * A creator's credits as their profile shows them: those they haven't hidden, latest release
   * first. Only for those who may see the profile (#89).
   *
   * @throws NotFound `creator_not_found` for anyone else, as for a handle nobody holds
   * @throws Validation `invalid_cursor`
   */
  async ofCreator(actor: Actor, handle: string, input: CreditPageInput): Promise<Page<CreditView>> {
    const person = await visibleCreator(this.#deps, actor, handle);
    return this.#page(person.id, false, input);
  }

  /**
   * The actor's own credits, hidden ones too, latest release first.
   *
   * @throws Validation `invalid_cursor`
   */
  async mine(actor: Actor, input: CreditPageInput): Promise<Page<CreditView>> {
    return this.#page(actor.userId, true, input);
  }

  /**
   * Hides one of the actor's own credits from their profile, or shows it again, in the web app.
   *
   * @throws Forbidden `agent_not_allowed` for an agent
   * @throws NotFound `credit_not_found` for anyone else's credit, as for none
   */
  async setHidden(actor: Actor, creditId: string, hidden: boolean): Promise<CreditView> {
    assertWebActor(actor);
    const { unitOfWork, credits, clock, logger } = this.#deps;
    const saved = await unitOfWork.run(async () => {
      const current = isUuid(creditId) ? await credits.get(creditId, { forUpdate: true }) : null;
      if (current?.userId !== actor.userId) throw creditNotFound();
      const next = shownCredit(current, hidden, clock.now());
      if (next !== current) await credits.update(next);
      return next;
    });
    logger.info({ creditId: saved.id }, hidden ? 'credit hidden' : 'credit shown');
    const [view] = await this.#views([saved]);
    return view!;
  }

  /** Forgets a deleted account's credits (§13). @returns how many there were */
  async forgetUser(userId: string): Promise<number> {
    const { unitOfWork, credits, logger } = this.#deps;
    const deleted = await unitOfWork.run(() => credits.deleteOf(userId));
    if (deleted > 0) logger.info({ userId, deleted }, 'credits deleted');
    return deleted;
  }

  async #page(
    userId: string,
    withHidden: boolean,
    input: CreditPageInput,
  ): Promise<Page<CreditView>> {
    const { limit, after } = pageRequest(input);
    const rows = await this.#deps.credits.listOf(userId, {
      withHidden,
      after: after === null ? null : positionOf(after),
      limit,
    });
    const page = toPage(rows, limit, ({ releasedOn, id }) => [releasedOn, id]);
    return { items: await this.#views(page.items), nextCursor: page.nextCursor };
  }

  /** The credits with the backers and buyers each member's link brought, counted now. */
  async #views(credits: readonly Credit[]): Promise<CreditView[]> {
    if (credits.length === 0) return [];
    const counts = new Map<string, number>();
    const keyOf = (projectId: string, refCode: string, kind: string) =>
      JSON.stringify([projectId, refCode, kind]);
    const [referrals, projects] = await Promise.all([
      this.#deps.ledger.referrals(
        credits.map(({ projectId, refCode }) => ({ projectId, refCode })),
      ),
      this.#deps.projects.getMany([...new Set(credits.map(({ projectId }) => projectId))]),
    ]);
    const openPages = new Map(
      projects.filter((p) => p.pageStatus === 'open').map((p) => [p.id, p.pageToken] as const),
    );
    for (const { projectId, refCode, incomeKind, payments } of referrals) {
      counts.set(keyOf(projectId, refCode, incomeKind), payments);
    }
    return credits.map((credit) => ({
      credit,
      backers: counts.get(keyOf(credit.projectId, credit.refCode, 'pledge')) ?? 0,
      buyers: counts.get(keyOf(credit.projectId, credit.refCode, 'sale')) ?? 0,
      pageUrl: memberLink(
        this.#deps.webUrl,
        openPages.get(credit.projectId) ?? null,
        credit.refCode,
      ),
    }));
  }
}

/** Where a page resumes: its cursor holds the last credit's release day and id. */
function positionOf(values: readonly CursorValue[]): CreditPosition {
  const [releasedOn, id] = values;
  if (
    values.length !== 2 ||
    typeof releasedOn !== 'string' ||
    !isIsoDate(releasedOn) ||
    typeof id !== 'string' ||
    !isUuid(id)
  ) {
    throw invalidCursor();
  }
  return { releasedOn, id };
}
