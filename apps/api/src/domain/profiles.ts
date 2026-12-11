import { type FieldError, Validation } from './errors.js';
import { cleanLine, cleanText, textLength } from './text.js';
import { canonicalTimezone } from './timezones.js';
import { checkWebUrl, hostOf } from './urls.js';
import { MAX_DISPLAY_NAME_LENGTH, type User } from './users.js';

/**
 * Creator profiles (#12): what creators say about themselves, and the rules for it. Inputs are
 * normalized (trimmed, lowercased where case means nothing, stripped of invisible characters)
 * and checked here. Every problem is reported at once, as field errors with their own codes, so a
 * form can mark each field.
 */

// --- Handles ---------------------------------------------------------------------------------

export const HANDLE_MIN_LENGTH = 3;
export const HANDLE_MAX_LENGTH = 30;

/**
 * Handles nobody may take: words that name parts of Troupe or roles in it, so that no creator
 * can pass for the product, its staff or an agent. Handles starting with `troupe` are reserved too.
 */
const RESERVED_HANDLES: ReadonlySet<string> = new Set([
  'about',
  'account',
  'accounts',
  'admin',
  'administrator',
  'anonymous',
  'anthropic',
  'api',
  'app',
  'apps',
  'auth',
  'billing',
  'blog',
  'careers',
  'claude',
  'claude_code',
  'claudecode',
  'clerk',
  'contact',
  'creator',
  'creators',
  'dashboard',
  'deleted',
  'dev',
  'docs',
  'email',
  'events',
  'everyone',
  'explore',
  'feed',
  'handles',
  'help',
  'here',
  'home',
  'info',
  'invitations',
  'invite',
  'invites',
  'jobs',
  'legal',
  'login',
  'logout',
  'mail',
  'mcp',
  'member',
  'members',
  'messages',
  'mod',
  'moderator',
  'new',
  'news',
  'notifications',
  'null',
  'official',
  'owner',
  'payments',
  'payouts',
  'press',
  'privacy',
  'profile',
  'projects',
  'public',
  'root',
  'search',
  'security',
  'settings',
  'signin',
  'signout',
  'signup',
  'staff',
  'status',
  'stripe',
  'support',
  'system',
  'team',
  'terms',
  'test',
  'undefined',
  'user',
  'users',
  'webhooks',
  'www',
]);
const RESERVED_PREFIX = 'troupe';

export type HandleRefusal = 'invalid' | 'reserved';

export type HandleCheck =
  | { readonly ok: true; readonly handle: string }
  | {
      readonly ok: false;
      readonly handle: string;
      readonly reason: HandleRefusal;
      readonly message: string;
    };

/** A handle as typed, made comparable: trimmed, without a leading `@`, in lowercase. */
export function normalizeHandle(input: string): string {
  return input.trim().replace(/^@/, '').toLowerCase();
}

/**
 * Whether a handle may be taken, as far as its form goes (whether someone has it is the
 * repository's question): 3 to 30 letters, digits, underscores and dots, starting with a letter or
 * digit, not ending with a dot, without two dots in a row, and not reserved.
 */
export function checkHandle(input: string): HandleCheck {
  const handle = normalizeHandle(input);
  const problem = handleFormatProblem(handle);
  if (problem !== null) return { ok: false, handle, reason: 'invalid', message: problem };
  if (RESERVED_HANDLES.has(handle) || handle.startsWith(RESERVED_PREFIX)) {
    return {
      ok: false,
      handle,
      reason: 'reserved',
      message: 'That handle is reserved. Pick another.',
    };
  }
  return { ok: true, handle };
}

function handleFormatProblem(handle: string): string | null {
  const length = [...handle].length;
  if (length < HANDLE_MIN_LENGTH || length > HANDLE_MAX_LENGTH) {
    return `A handle has ${HANDLE_MIN_LENGTH} to ${HANDLE_MAX_LENGTH} characters.`;
  }
  if (!/^[a-z0-9_.]+$/.test(handle)) return 'Use only letters, digits, underscores and dots.';
  if (!/^[a-z0-9]/.test(handle)) return 'Start with a letter or a digit.';
  if (handle.endsWith('.')) return 'A handle cannot end with a dot.';
  if (handle.includes('..')) return 'A handle cannot have two dots in a row.';
  return null;
}

// --- Profile fields --------------------------------------------------------------------------

export const MAX_BIO_LENGTH = 500;

/** The drawn characters someone can pick as their avatar. Until they pick one, the web app shows Troupe's logo. */
export const AVATAR_CHARACTERS = [
  'editor',
  'writer',
  'camera',
  'host',
  'thumbs',
  'sound',
  'animator',
  'designer',
  'organizer',
  'coder',
  'cook',
  'baker',
  'musician',
  'illustrator',
  'researcher',
  'hype',
  'nightowl',
  'earlybird',
  'finisher',
  'newbie',
] as const;
export const AVATAR_TONES = 5;

/** A drawn avatar: the character, its skin tone (0 to 4) and its female (`f`) or male (`m`) version. */
export interface AvatarPick {
  readonly character: string;
  readonly tone: number;
  readonly version: 'f' | 'm';
}

/** Where a drawn avatar is kept: in the avatar address, as `troupe:avatar/<character>/<tone>/<version>`. */
export const DRAWN_AVATAR_PREFIX = 'troupe:avatar/';

export function drawnAvatarUrl(pick: AvatarPick): string {
  return `${DRAWN_AVATAR_PREFIX}${pick.character}/${pick.tone}/${pick.version}`;
}
export const MAX_NICHES = 10;
export const NICHE_MIN_LENGTH = 2;
export const NICHE_MAX_LENGTH = 30;
const NICHE_PATTERN = /^[\p{L}\p{M}\p{N}](?:[\p{L}\p{M}\p{N} &'+./-]*[\p{L}\p{M}\p{N}+])?$/u;

/** The profile fields a creator can change; each one left out stays as it is. */
export interface ProfileChanges {
  readonly displayName?: string;
  readonly handle?: string;
  /** `null` (or only whitespace) removes the bio. */
  readonly bio?: string | null;
  readonly niches?: readonly string[];
  /** An IANA time zone name, such as `Europe/London`. */
  readonly timezone?: string;
  /** The drawn avatar; `null` goes back to Troupe's logo. */
  readonly avatar?: AvatarPick | null;
}

/** A profile change as it is stored: the avatar as its address. */
export type ParsedProfileChanges = Omit<ProfileChanges, 'avatar'> & {
  readonly avatarUrl?: string | null;
};

/**
 * Normalizes and checks a profile change.
 *
 * @returns the change as it should be stored: names and bio cleaned, the handle normalized,
 *   niches lowercased without repeats, and the time zone in its canonical spelling
 * @throws Validation `profile_invalid`, with one field error (and its code) per problem
 */
export function parseProfileChanges(input: ProfileChanges): ParsedProfileChanges {
  const errors: FieldError[] = [];
  const changes: { -readonly [K in keyof ParsedProfileChanges]: ParsedProfileChanges[K] } = {};

  if (input.avatar !== undefined) {
    const pick = input.avatar;
    if (pick === null) {
      changes.avatarUrl = null;
    } else if (
      !(AVATAR_CHARACTERS as readonly string[]).includes(pick.character) ||
      !Number.isInteger(pick.tone) ||
      pick.tone < 0 ||
      pick.tone >= AVATAR_TONES ||
      (pick.version !== 'f' && pick.version !== 'm')
    ) {
      errors.push({
        path: 'avatar',
        code: 'avatar_unknown',
        message: 'Pick one of the drawn avatars, a skin tone from 0 to 4, and f or m.',
      });
    } else {
      changes.avatarUrl = drawnAvatarUrl(pick);
    }
  }

  if (input.displayName !== undefined) {
    const name = cleanLine(input.displayName);
    if (name.length === 0) {
      errors.push({ path: 'displayName', code: 'display_name_empty', message: 'Enter a name.' });
    } else if (textLength(name) > MAX_DISPLAY_NAME_LENGTH) {
      errors.push({
        path: 'displayName',
        code: 'display_name_too_long',
        message: `A name has at most ${MAX_DISPLAY_NAME_LENGTH} characters.`,
      });
    } else {
      changes.displayName = name;
    }
  }

  if (input.handle !== undefined) {
    const check = checkHandle(input.handle);
    if (check.ok) changes.handle = check.handle;
    else errors.push({ path: 'handle', code: `handle_${check.reason}`, message: check.message });
  }

  if (input.bio !== undefined) {
    const bio = input.bio === null ? '' : cleanText(input.bio);
    if (textLength(bio) > MAX_BIO_LENGTH) {
      errors.push({
        path: 'bio',
        code: 'bio_too_long',
        message: `A bio has at most ${MAX_BIO_LENGTH} characters.`,
      });
    } else {
      changes.bio = bio.length === 0 ? null : bio;
    }
  }

  if (input.niches !== undefined) {
    const niches = parseNiches(input.niches, errors);
    if (niches !== null) changes.niches = niches;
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
      changes.timezone = timezone;
    }
  }

  if (errors.length > 0) {
    const message = errors.length === 1 ? errors[0]!.message : 'Some profile fields are not valid.';
    throw new Validation('profile_invalid', message, errors);
  }
  return changes;
}

/** Niches in lowercase, without repeats, in the order given; null when one was refused. */
function parseNiches(input: readonly string[], errors: FieldError[]): string[] | null {
  const niches: string[] = [];
  let refused = false;
  input.forEach((value, index) => {
    const niche = cleanLine(value).toLowerCase();
    const length = textLength(niche);
    if (length < NICHE_MIN_LENGTH || length > NICHE_MAX_LENGTH || !NICHE_PATTERN.test(niche)) {
      refused = true;
      errors.push({
        path: `niches.${index}`,
        code: 'niche_invalid',
        message: `Use ${NICHE_MIN_LENGTH} to ${NICHE_MAX_LENGTH} letters, digits, spaces or & ' + . / -.`,
      });
    } else if (!niches.includes(niche)) {
      niches.push(niche);
    }
  });
  if (niches.length > MAX_NICHES) {
    errors.push({
      path: 'niches',
      code: 'too_many_niches',
      message: `Pick at most ${MAX_NICHES} niches.`,
    });
    return null;
  }
  return refused ? null : niches;
}

// --- Social links ----------------------------------------------------------------------------

export const SOCIAL_PLATFORMS = [
  'instagram',
  'tiktok',
  'youtube',
  'x',
  'twitch',
  'linkedin',
  'threads',
  'facebook',
  'pinterest',
  'snapchat',
  'patreon',
  'substack',
  'website',
] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];

export const MAX_SOCIAL_LINKS = 10;

/** The sites a link for each platform may point at (and their subdomains, such as `www.`). */
const PLATFORM_SITES: Readonly<
  Record<Exclude<SocialPlatform, 'website'>, { readonly name: string; readonly domains: string[] }>
> = {
  instagram: { name: 'Instagram', domains: ['instagram.com'] },
  tiktok: { name: 'TikTok', domains: ['tiktok.com'] },
  youtube: { name: 'YouTube', domains: ['youtube.com', 'youtu.be'] },
  x: { name: 'X', domains: ['x.com', 'twitter.com'] },
  twitch: { name: 'Twitch', domains: ['twitch.tv'] },
  linkedin: { name: 'LinkedIn', domains: ['linkedin.com'] },
  threads: { name: 'Threads', domains: ['threads.net', 'threads.com'] },
  facebook: { name: 'Facebook', domains: ['facebook.com', 'fb.com'] },
  pinterest: { name: 'Pinterest', domains: ['pinterest.com'] },
  snapchat: { name: 'Snapchat', domains: ['snapchat.com'] },
  patreon: { name: 'Patreon', domains: ['patreon.com'] },
  substack: { name: 'Substack', domains: ['substack.com'] },
};

/** A link on a creator's profile: a platform and an https URL on that platform's site. */
export interface SocialLink {
  readonly platform: SocialPlatform;
  readonly url: string;
}

/**
 * Checks a creator's whole list of links, in the order they should show.
 *
 * @returns the links with each URL in its normalized form (`https://Instagram.com/ada` becomes
 *   `https://instagram.com/ada`)
 * @throws Validation `social_links_invalid`, with field errors at `links.<index>.url`
 */
export function parseSocialLinks(input: readonly SocialLink[]): SocialLink[] {
  const errors: FieldError[] = [];
  if (input.length > MAX_SOCIAL_LINKS) {
    errors.push({
      path: 'links',
      code: 'too_many_links',
      message: `Add at most ${MAX_SOCIAL_LINKS} links.`,
    });
  }
  const links: SocialLink[] = [];
  input.forEach((link, index) => {
    const path = `links.${index}.url`;
    const checked = checkLinkUrl(link.platform, link.url);
    if ('code' in checked) {
      errors.push({ path, ...checked });
    } else if (links.some((other) => other.url === checked.url)) {
      errors.push({ path, code: 'duplicate_link', message: 'This link is already on the list.' });
    } else {
      links.push({ platform: link.platform, url: checked.url });
    }
  });
  if (errors.length > 0) {
    const message = errors.length === 1 ? errors[0]!.message : 'Some links are not valid.';
    throw new Validation('social_links_invalid', message, errors);
  }
  return links;
}

function checkLinkUrl(
  platform: SocialPlatform,
  value: string,
): { readonly url: string } | { readonly code: string; readonly message: string } {
  const checked = checkWebUrl(value);
  if ('code' in checked || platform === 'website') return checked;
  const host = hostOf(new URL(checked.url));
  const site = PLATFORM_SITES[platform];
  const onSite = site.domains.some((domain) => host === domain || host.endsWith(`.${domain}`));
  if (!onSite) return { code: 'url_wrong_platform', message: `That is not a ${site.name} link.` };
  return checked;
}

// --- What other creators see ----------------------------------------------------------------

/** A creator as other creators see them: never the email or anything else about the account. */
export interface CreatorProfile {
  readonly id: string;
  readonly handle: string;
  readonly displayName: string;
  readonly avatarUrl: string | null;
  readonly bio: string | null;
  readonly niches: readonly string[];
  readonly socialLinks: readonly SocialLink[];
  readonly timezone: string;
}

/** A creator in search results. */
export type CreatorSummary = Pick<
  CreatorProfile,
  'id' | 'handle' | 'displayName' | 'avatarUrl' | 'niches'
>;

/** Whether other creators can find this user: not deleted, and with a handle to be found by. */
export function isDiscoverable(user: User): user is User & { readonly handle: string } {
  return user.deletedAt === null && user.handle !== null;
}

/** What decides whether a viewer may see someone's profile (#89). */
export interface ProfileViewing {
  /** Who is looking. */
  readonly viewerId: string;
  /** Whose profile it is. */
  readonly person: User;
  /** Whether the two are current members of one project: neither has left it. */
  readonly shareProject: boolean;
  /**
   * Whether the viewer owns a project the person has an open application to (#93): the owners
   * may see who is applying until they decide.
   */
  readonly reviewsApplication: boolean;
}

/**
 * Whether a viewer may see a person's profile (#89): their own, that of someone they share a
 * current project with, or that of someone with an open application to a project they own (#93).
 * Troupe has no open directory, so anyone else is refused exactly as a handle nobody holds is. A
 * deleted person, or one without a handle, is never seen.
 */
export function canSeeProfile(viewing: ProfileViewing): boolean {
  const { viewerId, person, shareProject, reviewsApplication } = viewing;
  return isDiscoverable(person) && (person.id === viewerId || shareProject || reviewsApplication);
}

export function creatorProfileOf(
  user: User & { readonly handle: string },
  socialLinks: readonly SocialLink[],
): CreatorProfile {
  return { ...creatorSummaryOf(user), bio: user.bio, socialLinks, timezone: user.timezone };
}

export function creatorSummaryOf(user: User & { readonly handle: string }): CreatorSummary {
  return {
    id: user.id,
    handle: user.handle,
    displayName: user.displayName,
    avatarUrl: user.avatarUrl,
    niches: user.niches,
  };
}

/** A search query made comparable: trimmed, without a leading `@`, one space per gap, lowercase. */
export function normalizeSearchQuery(input: string): string {
  return cleanLine(input).replace(/^@/, '').toLowerCase();
}

export const SEARCH_QUERY_MIN_LENGTH = 2;
export const SEARCH_QUERY_MAX_LENGTH = 50;

/**
 * Where a creator ranks for a query: 0 when the handle is the query, 1 when it starts with it, 2
 * when the handle or the name contains it; null for no match. Search lists by rank, then handle.
 */
export function searchRank(user: User & { readonly handle: string }, query: string): number | null {
  if (user.handle === query) return 0;
  if (user.handle.startsWith(query)) return 1;
  if (user.handle.includes(query) || user.displayName.toLowerCase().includes(query)) return 2;
  return null;
}
