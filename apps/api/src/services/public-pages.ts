import { type PageCampaign, pageCampaign } from '../domain/campaigns.js';
import { parseRefCode } from '../domain/memberships.js';
import { pageOffers } from '../domain/offers.js';
import type { Project } from '../domain/projects.js';
import {
  isPageToken,
  pageNotFound,
  type PublicPage,
  publicPage,
  VISIT_WINDOW_MS,
} from '../domain/public-pages.js';
import { localTime } from '../domain/timezones.js';
import type { Clock } from '../ports/clock.js';
import type { CampaignRepository } from '../repositories/campaigns.js';
import type { OfferRepository } from '../repositories/offers.js';
import type { PurchaseRepository } from '../repositories/purchases.js';
import type { PageVisitRepository } from '../repositories/page-visits.js';
import type { PledgeRepository } from '../repositories/pledges.js';
import type { MembershipRepository, ProjectRepository } from '../repositories/projects.js';
import type { RoleRepository } from '../repositories/roles.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import { newVisitSalt, visitorKey } from './visitors.js';

export interface PublicPageServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly projects: ProjectRepository;
  readonly memberships: MembershipRepository;
  readonly roles: RoleRepository;
  readonly visits: PageVisitRepository;
  /** The live campaign (#97), and what its pledges add up to. */
  readonly campaigns: CampaignRepository;
  readonly pledges: PledgeRepository;
  /** What the project sells from its page (#38, #144), and what is left of each (#147). */
  readonly offers: OfferRepository;
  readonly purchases: Pick<PurchaseRepository, 'tally'>;
  readonly clock: Clock;
}

/**
 * Who opened a page. The address and browser only make the visitor's key, and are never stored or
 * logged as they are.
 */
export interface Visitor {
  readonly address: string;
  readonly userAgent: string;
  /** The `?ref=` the link carried, as it came; anything that isn't a member's code is ignored. */
  readonly ref: string | null;
  /** The signed-in user, if any: the project's own members are not counted. */
  readonly userId: string | null;
}

/**
 * The unlisted project page (#92), for anyone with its link: no sign-in, and only what the page
 * shows. Each view by someone outside the project counts as a visit, credited to the member whose
 * `?ref=` the link carried, at most once an hour per visitor.
 */
export class PublicPageService {
  readonly #deps: PublicPageServiceDeps;
  /** Today's salt (UTC), once read: it never changes during its day. */
  #salt: { readonly day: string; readonly salt: string } | null = null;

  constructor(deps: PublicPageServiceDeps) {
    this.#deps = deps;
  }

  /**
   * The page a token opens, counting the visit.
   *
   * @throws NotFound `page_not_found` for a draft, closed, rotated or unknown page, alike
   */
  async view(token: string, visitor: Visitor): Promise<PublicPage> {
    const { projects, memberships, roles, offers, purchases, clock } = this.#deps;
    const project = isPageToken(token) ? await projects.getByPageToken(token) : null;
    if (project?.pageStatus !== 'open') throw pageNotFound();
    const [members, projectRoles, campaign, projectOffers, tallies] = await Promise.all([
      memberships.list(project.id),
      roles.list(project.id),
      this.#campaign(project.id),
      offers.list(project.id),
      purchases.tally(project.id, clock.now()),
    ]);
    if (!members.some(({ user }) => user.id === visitor.userId)) {
      await this.#count(project, visitor);
    }
    return publicPage(project, members, projectRoles, campaign, pageOffers(projectOffers, tallies));
  }

  /**
   * The project's campaign once launched, with its progress, also after the deadline (#98); null
   * for none, or only a draft.
   */
  async #campaign(projectId: string): Promise<PageCampaign | null> {
    const { campaigns, pledges, clock } = this.#deps;
    const campaign = await campaigns.byProject(projectId);
    if (campaign === null || campaign.status === 'draft') return null;
    const [totals, held] = await Promise.all([
      pledges.totals(campaign.id),
      pledges.held(campaign.id, clock.now()),
    ]);
    return pageCampaign(campaign, totals, held);
  }

  async #count(project: Project, visitor: Visitor): Promise<void> {
    const { unitOfWork, memberships, visits, clock } = this.#deps;
    const at = clock.now();
    const code = parseRefCode(visitor.ref);
    const member = code === null ? null : await memberships.getByRefCode(project.id, code);
    const key = visitorKey(await this.#saltOf(at), {
      projectId: project.id,
      address: visitor.address,
      userAgent: visitor.userAgent,
    });
    await unitOfWork.run(() =>
      visits.count(
        {
          projectId: project.id,
          memberId: member?.id ?? null,
          visitorKey: key,
          day: localTime(at, project.timezone).day,
          at,
        },
        new Date(at.getTime() - VISIT_WINDOW_MS),
      ),
    );
  }

  async #saltOf(at: Date): Promise<string> {
    const day = at.toISOString().slice(0, 10);
    if (this.#salt?.day !== day) {
      this.#salt = { day, salt: await this.#deps.visits.salt(day, newVisitSalt()) };
    }
    return this.#salt.salt;
  }
}
