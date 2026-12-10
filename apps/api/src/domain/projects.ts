import { type FieldError, InvalidState, Validation } from './errors.js';
import { cleanLine, cleanText, textLength } from './text.js';
import { canonicalTimezone } from './timezones.js';
import { checkWebUrl } from './urls.js';

/**
 * Projects (#13): where a collab lives. A project is `forming` while the creators agree on terms,
 * `active` once they have an agreement (#17), and `done` when the owner completes it. A funded
 * project that won't ship is `cancelled` (#99): by every member, or by the rule that refunds its
 * backers 90 days after its release date.
 */
export const PROJECT_STATUSES = ['forming', 'active', 'done', 'cancelled'] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

/** Whether the project's work is over, done or cancelled: then it is read-only. */
export function projectEnded(status: ProjectStatus): status is 'done' | 'cancelled' {
  return status === 'done' || status === 'cancelled';
}

/** What refuses a change to a project whose work is over: 409 `project_done` or `project_cancelled`. */
export function projectEndedError(status: 'done' | 'cancelled'): InvalidState {
  return status === 'done'
    ? new InvalidState('project_done', 'This project is done, so it no longer changes.')
    : new InvalidState('project_cancelled', 'This project was cancelled, so it no longer changes.');
}

/**
 * A member's role. Owners run the project; members work in it and share in it. Joining members
 * (#94) were picked for it, from an application or an invitation, and agree its terms first: they
 * become members once an agreement that names them is in force.
 */
export const ROLES = ['owner', 'member', 'joining'] as const;
export type Role = (typeof ROLES)[number];

/**
 * The unlisted project page (#90): a `draft` until an owner first opens it, then `open` (its link
 * works) or `closed` (it doesn't), as often as the owner likes.
 */
export const PAGE_STATUSES = ['draft', 'open', 'closed'] as const;
export type PageStatus = (typeof PAGE_STATUSES)[number];

export interface Project {
  readonly id: string;
  readonly title: string;
  /**
   * The public description of the idea (#90): what anyone with the page's link reads, next to the
   * pitch video. The organizer decides how much of the idea it gives away; the rest goes in the
   * plan.
   */
  readonly description: string | null;
  /** The organizer's pitch video (#90): an https link to it. Troupe never stores the video. */
  readonly pitchVideoUrl: string | null;
  /** The private plan (#90, once the `story`): the whole idea and how the team makes it. */
  readonly plan: string | null;
  /** IANA time zone for the project's dates, such as a launch day. */
  readonly timezone: string;
  readonly status: ProjectStatus;
  /** When an owner activated it (#17); null while it is forming. */
  readonly activatedAt: Date | null;
  /** When an owner completed it (#17); null until it is done. */
  readonly completedAt: Date | null;
  /** When it was cancelled (#99); null unless it is. */
  readonly cancelledAt: Date | null;
  readonly pageStatus: PageStatus;
  /**
   * What the page's link carries (#90): 128 random bits in base64url, never the project's id,
   * whose UUIDv7 gives away when it was made. It is meant to be shared, so it is kept as it is.
   * Null until the page is first opened; rotating it replaces it.
   */
  readonly pageToken: string | null;
  /** When the page was last opened; null while it is a draft. */
  readonly pageOpenedAt: Date | null;
  /** When the page was closed; null unless it is closed. */
  readonly pageClosedAt: Date | null;
  /** The user who created it, and its first owner. */
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly version: number;
}

/**
 * A user's place in a project (#14). Ending a membership keeps the row, with `leftAt` set, so
 * what the member did and earned keeps pointing at them; a user has one row per project.
 */
export interface Membership {
  readonly id: string;
  readonly projectId: string;
  readonly userId: string;
  readonly role: Role;
  /**
   * The open role (#91) they were picked for, from an application (#94); null for an owner who
   * started the project and for someone invited. It stays theirs once they are a member.
   */
  readonly roleId: string | null;
  /** The member's referral code: leads, RSVPs and sales that carry it are credited to them. */
  readonly refCode: string;
  /**
   * Whether the project page (#92) shows the member: off until they turn it on, and again each
   * time they join. Owners are on the page whatever it says.
   */
  readonly showOnPage: boolean;
  readonly joinedAt: Date;
  /** When the membership ended (left, removed, or the account was deleted); null while current. */
  readonly leftAt: Date | null;
}

export const MAX_PROJECT_TITLE_LENGTH = 120;
export const MAX_PROJECT_DESCRIPTION_LENGTH = 5_000;
export const MAX_PROJECT_PLAN_LENGTH = 10_000;
export const MAX_PITCH_VIDEO_URL_LENGTH = 2_048;

/** Project fields a creator writes; each one left out of a change stays as it is. */
export interface ProjectFields {
  readonly title?: string;
  /** `null` (or only whitespace) removes the description. */
  readonly description?: string | null;
  /** `null` (or only whitespace) removes the link. */
  readonly pitchVideoUrl?: string | null;
  /** `null` (or only whitespace) removes the plan. */
  readonly plan?: string | null;
  readonly timezone?: string;
}

/**
 * Checks a new project's fields: a title is required.
 *
 * @throws Validation `project_invalid`, with a field error (and code) per problem
 */
export function parseNewProject(
  input: ProjectFields & { readonly title: string },
): ProjectFields & {
  readonly title: string;
} {
  const fields = parseProjectChanges(input);
  return { ...fields, title: fields.title ?? '' };
}

/**
 * Checks a change to a project's fields, normalizing each one given: the title on one line, the
 * description and plan cleaned with their line breaks kept, the video link as a whole https URL,
 * the time zone in its canonical spelling.
 *
 * @throws Validation `project_invalid`, with a field error (and code) per problem
 */
export function parseProjectChanges(input: ProjectFields): ProjectFields {
  const errors: FieldError[] = [];
  const fields: { -readonly [K in keyof ProjectFields]: ProjectFields[K] } = {};

  if (input.title !== undefined) {
    const title = cleanLine(input.title);
    if (title.length === 0) {
      errors.push({ path: 'title', code: 'title_empty', message: 'Give the project a title.' });
    } else if (textLength(title) > MAX_PROJECT_TITLE_LENGTH) {
      errors.push({
        path: 'title',
        code: 'title_too_long',
        message: `A title has at most ${MAX_PROJECT_TITLE_LENGTH} characters.`,
      });
    } else {
      fields.title = title;
    }
  }

  if (input.description !== undefined) {
    const description = input.description === null ? '' : cleanText(input.description);
    if (textLength(description) > MAX_PROJECT_DESCRIPTION_LENGTH) {
      errors.push({
        path: 'description',
        code: 'description_too_long',
        message: `The description has at most ${MAX_PROJECT_DESCRIPTION_LENGTH} characters.`,
      });
    } else {
      fields.description = description.length === 0 ? null : description;
    }
  }

  if (input.pitchVideoUrl !== undefined) {
    const text = input.pitchVideoUrl === null ? '' : input.pitchVideoUrl.trim();
    if (text.length === 0) {
      fields.pitchVideoUrl = null;
    } else {
      const checked = checkWebUrl(text, MAX_PITCH_VIDEO_URL_LENGTH);
      if ('url' in checked) {
        fields.pitchVideoUrl = checked.url;
      } else {
        errors.push({ path: 'pitchVideoUrl', code: checked.code, message: checked.message });
      }
    }
  }

  if (input.plan !== undefined) {
    const plan = input.plan === null ? '' : cleanText(input.plan);
    if (textLength(plan) > MAX_PROJECT_PLAN_LENGTH) {
      errors.push({
        path: 'plan',
        code: 'plan_too_long',
        message: `The plan has at most ${MAX_PROJECT_PLAN_LENGTH} characters.`,
      });
    } else {
      fields.plan = plan.length === 0 ? null : plan;
    }
  }

  if (input.timezone !== undefined) {
    const timezone = canonicalTimezone(input.timezone);
    if (timezone === null) {
      errors.push({
        path: 'timezone',
        code: 'timezone_unknown',
        message: 'Use a time zone name such as Europe/London or America/New_York.',
      });
    } else {
      fields.timezone = timezone;
    }
  }

  if (errors.length > 0) {
    const message = errors.length === 1 ? errors[0]!.message : 'Some project fields are not valid.';
    throw new Validation('project_invalid', message, errors);
  }
  return fields;
}

// --- The pitch and its page (#90) -------------------------------------------------------------

/** The page's state, as the project keeps it. */
export type ProjectPage = Pick<
  Project,
  'pageStatus' | 'pageToken' | 'pageOpenedAt' | 'pageClosedAt'
>;

/** A new project's page: a draft, with no link yet. */
export const DRAFT_PAGE: ProjectPage = {
  pageStatus: 'draft',
  pageToken: null,
  pageOpenedAt: null,
  pageClosedAt: null,
};

export function pageOf(project: ProjectPage): ProjectPage {
  const { pageStatus, pageToken, pageOpenedAt, pageClosedAt } = project;
  return { pageStatus, pageToken, pageOpenedAt, pageClosedAt };
}

function needsDescription(message: string): Validation {
  return new Validation('page_needs_description', message, [
    { path: 'description', code: 'page_needs_description', message },
  ]);
}

/**
 * The page once opened: with the token it has, or `newToken` the first time. A page needs a
 * description, since that is what people with the link read. Opening an open page changes
 * nothing.
 *
 * @throws Validation `page_needs_description`
 */
export function openPage(
  project: Pick<Project, 'description'> & ProjectPage,
  at: Date,
  newToken: string,
): ProjectPage {
  if (project.pageStatus === 'open') return pageOf(project);
  if (project.description === null) {
    throw needsDescription('Write a description before opening the page: it is what people read.');
  }
  return {
    pageStatus: 'open',
    pageToken: project.pageToken ?? newToken,
    pageOpenedAt: at,
    pageClosedAt: null,
  };
}

function neverOpened(): InvalidState {
  return new InvalidState(
    'page_not_opened',
    'The page has not been opened yet, so it has no link.',
  );
}

/**
 * The page once closed: its link stops working until an owner opens it again. Closing a closed
 * page changes nothing.
 *
 * @throws InvalidState `page_not_opened` for a page that was never opened
 */
export function closePage(project: ProjectPage, at: Date): ProjectPage {
  if (project.pageStatus === 'draft') throw neverOpened();
  if (project.pageStatus === 'closed') return pageOf(project);
  return { ...pageOf(project), pageStatus: 'closed', pageClosedAt: at };
}

/**
 * The page with a new token: the old link stops working at once, whether the page is open or
 * closed.
 *
 * @throws InvalidState `page_not_opened` for a page that was never opened, which has no link
 */
export function rotatePage(project: ProjectPage, newToken: string): ProjectPage {
  if (project.pageStatus === 'draft') throw neverOpened();
  return { ...pageOf(project), pageToken: newToken };
}

/**
 * Checks a change against the page: an open page keeps its description, since that is what it
 * shows. Closing the page first lets the description go.
 *
 * @throws Validation `page_needs_description`
 */
export function checkPitchChange(project: ProjectPage, changes: ProjectFields): void {
  if (project.pageStatus === 'open' && changes.description === null) {
    throw needsDescription('The page is open, so it needs its description. Close it first.');
  }
}

/**
 * What a pitch fingerprint is the SHA-256 of: the description, the plan and the video link, as a
 * JSON array in that order, with `null` for any missing. Whoever holds the three can rebuild this
 * text and check it against a fingerprint in the project's history, which keeps only the hash and
 * when it was taken: never the plan.
 */
export function pitchFingerprintText(
  pitch: Pick<Project, 'description' | 'plan' | 'pitchVideoUrl'>,
): string {
  return JSON.stringify([pitch.description, pitch.plan, pitch.pitchVideoUrl]);
}
