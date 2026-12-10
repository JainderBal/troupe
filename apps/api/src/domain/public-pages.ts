import type { PageCampaign } from './campaigns.js';
import { NotFound } from './errors.js';
import { slotsLeft } from './memberships.js';
import type { PageOffer } from './offers.js';
import type { Project, Role as MemberRole } from './projects.js';
import type { Pay, Role } from './roles.js';
import type { User } from './users.js';

/**
 * The project page as anyone with its link sees it (#92): the pitch, who is behind it, and the
 * roles that are open. It holds what the organizer made public and the members who chose to be
 * on it, and nothing else: never the plan, an email, a user or membership id, a referral code or
 * the project's id, whose UUIDv7 gives away when it was made.
 */
export interface PublicPage {
  readonly title: string;
  /** Never empty: a page opens only with a description, and keeps it while it is open (#90). */
  readonly description: string;
  readonly pitchVideoUrl: string | null;
  /** The owners, whose pitch it is: always on the page, earliest joined first. */
  readonly owners: readonly PagePerson[];
  /** The members who chose to be on the page (`showOnPage`), earliest joined first. */
  readonly members: readonly PagePerson[];
  /** The open roles (#91), in the project's order. */
  readonly roles: readonly PageRole[];
  /** Its live campaign (#97), with its progress; null when it has none, or only a draft. */
  readonly campaign: PageCampaign | null;
  /** What it sells once done (#38): its offers on sale, oldest first. */
  readonly offers: readonly PageOffer[];
}

/** Someone on the page: a name and a picture, and nothing that leads to their account. */
export interface PagePerson {
  readonly displayName: string;
  readonly avatarUrl: string | null;
}

/** An open role (#91), as an applicant reads it. */
export interface PageRole {
  /** What an application (#93) names. */
  readonly id: string;
  readonly title: string;
  readonly description: string | null;
  readonly pay: Pay;
  readonly slots: number;
  /** The slots nobody has been picked for (#94). */
  readonly slotsLeft: number;
  readonly adultsOnly: boolean;
  readonly inPerson: boolean;
  readonly location: string | null;
  readonly questions: readonly string[];
  readonly videoRequired: boolean;
}

/** A current member and their user record, as the page needs them. */
export interface PageMember {
  readonly membership: {
    readonly role: MemberRole;
    /** The open role they were picked for, which fills one of its slots. */
    readonly roleId: string | null;
    /** Whether the member chose to be on the page; owners always are. */
    readonly showOnPage: boolean;
  };
  readonly user: Pick<User, 'displayName' | 'avatarUrl'>;
}

/** One day's visits to a page through one member's link (#14), or through nobody's. */
export interface PageVisitCount {
  /** The day in the project's time zone, `YYYY-MM-DD`. */
  readonly day: string;
  /**
   * The member whose `?ref=` the visitors came with. Null when they came with none, or with a
   * code that no current member of the project holds.
   */
  readonly memberId: string | null;
  readonly visits: number;
}

/** A visitor is counted at most once an hour on each page (#92). */
export const VISIT_WINDOW_MS = 60 * 60_000;

/** How far back owners see visits: today and the 89 days before it, in the project's time zone. */
export const VISIT_HISTORY_DAYS = 90;

/** What a page token looks like (`newPageToken`): 22 base64url characters, 128 bits. */
const PAGE_TOKEN = /^[A-Za-z0-9_-]{22}$/;

/** Whether `value` could be a page token. Anything else opens nothing, without a lookup. */
export function isPageToken(value: string): boolean {
  return PAGE_TOKEN.test(value);
}

/**
 * The one answer for a link that opens nothing: a draft, a closed page, a rotated link and a
 * token that never existed all get it, so a link never tells what it once was.
 */
export function pageNotFound(): NotFound {
  return new NotFound('page_not_found', 'Page not found.');
}

/**
 * The page a link opens: the project's pitch, its owners, the members who chose to be shown and
 * its open roles. Call it only for an open page.
 *
 * @param members the project's current members, earliest joined first
 * @param roles the project's roles, in its order
 * @param campaign its live campaign, as the page shows it (`pageCampaign`); null for none
 * @param offers its offers on sale, as the page shows them (`pageOffers`)
 */
export function publicPage(
  project: Pick<Project, 'title' | 'description' | 'pitchVideoUrl'>,
  members: readonly PageMember[],
  roles: readonly Role[],
  campaign: PageCampaign | null = null,
  offers: readonly PageOffer[] = [],
): PublicPage {
  const memberships = members.map(({ membership }) => membership);
  return {
    title: project.title,
    description: project.description ?? '',
    pitchVideoUrl: project.pitchVideoUrl,
    owners: members.filter(({ membership }) => membership.role === 'owner').map(pagePerson),
    members: members
      .filter(({ membership }) => membership.role === 'member' && membership.showOnPage)
      .map(pagePerson),
    roles: roles
      .filter((role) => role.status === 'open')
      .map((role) => pageRole(role, memberships)),
    campaign,
    offers,
  };
}

function pagePerson({ user }: PageMember): PagePerson {
  return { displayName: user.displayName, avatarUrl: user.avatarUrl };
}

function pageRole(role: Role, memberships: readonly PageMember['membership'][]): PageRole {
  return {
    id: role.id,
    title: role.title,
    description: role.description,
    pay: role.pay,
    slots: role.slots,
    slotsLeft: slotsLeft(role, memberships),
    adultsOnly: role.adultsOnly,
    inPerson: role.inPerson,
    location: role.location,
    questions: role.questions,
    videoRequired: role.videoRequired,
  };
}
