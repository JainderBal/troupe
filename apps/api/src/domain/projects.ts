import { type FieldError, Validation } from './errors.js';
import { cleanLine, cleanText, textLength } from './text.js';
import { canonicalTimezone } from './timezones.js';

/**
 * Projects (#13): where a collab lives. A project is `forming` while the creators agree on terms,
 * `active` once they have an agreement (#17), and `done` when the owner completes it.
 */
export const PROJECT_STATUSES = ['forming', 'active', 'done'] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

/** A member's role. Owners run the project; every member works in it and shares in it. */
export const ROLES = ['owner', 'member'] as const;
export type Role = (typeof ROLES)[number];

export interface Project {
  readonly id: string;
  readonly title: string;
  /** The shared narrative: what the collab is and why the creators are doing it together. */
  readonly story: string | null;
  /** IANA time zone for the project's dates, such as a launch day. */
  readonly timezone: string;
  readonly status: ProjectStatus;
  /** When an owner activated it (#17); null while it is forming. */
  readonly activatedAt: Date | null;
  /** When an owner completed it (#17); null until it is done. */
  readonly completedAt: Date | null;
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
  /** The member's referral code: leads, RSVPs and sales that carry it are credited to them. */
  readonly refCode: string;
  readonly joinedAt: Date;
  /** When the membership ended (left, removed, or the account was deleted); null while current. */
  readonly leftAt: Date | null;
}

export const MAX_PROJECT_TITLE_LENGTH = 120;
export const MAX_PROJECT_STORY_LENGTH = 10_000;

/** Project fields a creator writes; each one left out of a change stays as it is. */
export interface ProjectFields {
  readonly title?: string;
  /** `null` (or only whitespace) removes the story. */
  readonly story?: string | null;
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
 * story cleaned with its line breaks kept, the time zone in its canonical spelling.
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

  if (input.story !== undefined) {
    const story = input.story === null ? '' : cleanText(input.story);
    if (textLength(story) > MAX_PROJECT_STORY_LENGTH) {
      errors.push({
        path: 'story',
        code: 'story_too_long',
        message: `The story has at most ${MAX_PROJECT_STORY_LENGTH} characters.`,
      });
    } else {
      fields.story = story.length === 0 ? null : story;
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
