import { type FieldError, Validation } from './errors.js';
import type { PageStatus } from './projects.js';
import { cleanText, textLength } from './text.js';
import { localTime } from './timezones.js';
import { checkWebUrl } from './urls.js';
import type { ActorChannel } from './users.js';

/**
 * The pitch and release kit (#52): what each member needs to spread the project through their own
 * audience. Owners set the project's template: an AutoDM keyword, the DM text, and captions for
 * the pitch and for release day. Each member starts from it, keeps their own copy of the texts,
 * and gets their own link to the project's page. Troupe never posts or sends a DM for anyone.
 */

/** The texts a kit holds, in the order they show. */
export const KIT_TEXTS = ['dmText', 'pitchCaption', 'releaseCaption'] as const;
export type KitText = (typeof KIT_TEXTS)[number];

/** As long as the longest caption Instagram takes. */
export const MAX_KIT_TEXT_LENGTH = 2_200;
export const MAX_AUTO_DM_KEYWORD_LENGTH = 30;
export const MAX_RELEASE_POST_URL_LENGTH = 2_048;
/** Where a member's own link goes in a text. */
export const LINK_PLACEHOLDER = '{link}';
/** Release day's reminder goes from this hour on, in the project's time zone. */
export const RELEASE_REMINDER_HOUR = 9;

/** Troupe's own words, until the owners write theirs. */
export const DEFAULT_KIT_TEXTS: Readonly<Record<KitText, string>> = {
  dmText: "Thanks for asking! Here's the project, with the roles that are open: {link}",
  pitchCaption:
    "I'm making something with a team, and we're looking for people to join. See the project " +
    'and the open roles: {link}',
  releaseCaption:
    "It's out! We made this together, and today we're all releasing our part. See the whole " +
    'project: {link}',
};

/** The project's kit template: what every member's kit starts from. */
export interface KitTemplate {
  readonly projectId: string;
  /** The word people comment or send to get the DM from a member's AutoDM tool; null for none. */
  readonly autoDmKeyword: string | null;
  readonly dmText: string;
  readonly pitchCaption: string;
  readonly releaseCaption: string;
  /** Who last wrote it; null while it is Troupe's own. */
  readonly updatedBy: string | null;
  readonly updatedAt: Date | null;
  /** 1 while it is Troupe's own; each change adds one. */
  readonly version: number;
}

/** The template a project has before its owners write one. */
export function defaultKitTemplate(projectId: string): KitTemplate {
  return {
    projectId,
    autoDmKeyword: null,
    ...DEFAULT_KIT_TEXTS,
    updatedBy: null,
    updatedAt: null,
    version: 1,
  };
}

/**
 * A member's own kit: their copy of each text (null while they keep the template's, so a change
 * to the template reaches them), and their part's post on release day.
 */
export interface MemberKit {
  readonly membershipId: string;
  readonly projectId: string;
  readonly dmText: string | null;
  readonly pitchCaption: string | null;
  readonly releaseCaption: string | null;
  /** Where they posted their part on release day: an https link Troupe never opens. */
  readonly releasePostUrl: string | null;
  readonly releasePostedAt: Date | null;
  /** How the kit last changed: in the web app, or through their own Claude Code. */
  readonly via: ActorChannel;
  readonly updatedAt: Date;
}

/** A member's kit before they change anything. */
export function emptyMemberKit(
  projectId: string,
  membershipId: string,
  now: Date,
  via: ActorChannel,
): MemberKit {
  return {
    membershipId,
    projectId,
    dmText: null,
    pitchCaption: null,
    releaseCaption: null,
    releasePostUrl: null,
    releasePostedAt: null,
    via,
    updatedAt: now,
  };
}

/** What owners send for the template: every field, null for Troupe's own text or no keyword. */
export interface KitTemplateInput {
  readonly autoDmKeyword: string | null;
  readonly dmText: string | null;
  readonly pitchCaption: string | null;
  readonly releaseCaption: string | null;
}

/** What a member changes in their own kit: null, or blank, takes the template's text again. */
export type MemberKitInput = Partial<Record<KitText, string | null>>;

function kitInvalid(errors: readonly FieldError[]): Validation {
  return new Validation('kit_invalid', 'Some of the kit is not valid.', errors);
}

/** One text, cleaned: null when blank, so the text it stands in for shows instead. */
function checkText(field: KitText, value: string | null, errors: FieldError[]): string | null {
  const text = value === null ? '' : cleanText(value);
  if (text === '') return null;
  if (textLength(text) > MAX_KIT_TEXT_LENGTH) {
    errors.push({
      path: field,
      code: 'text_too_long',
      message: `Keep it to ${MAX_KIT_TEXT_LENGTH} characters.`,
    });
  }
  return text;
}

/**
 * The template the owners sent, cleaned, at the next version.
 *
 * @throws Validation `kit_invalid`, naming every field with its code: `keyword_invalid` for a
 *   keyword that isn't one word of letters and digits, `keyword_too_long`, and `text_too_long`
 */
export function checkKitTemplate(
  current: KitTemplate,
  input: KitTemplateInput,
  by: string,
  now: Date,
): KitTemplate {
  const errors: FieldError[] = [];
  const keyword = input.autoDmKeyword === null ? '' : input.autoDmKeyword.trim();
  if (keyword !== '' && !/^[\p{L}\p{N}]+$/u.test(keyword)) {
    errors.push({
      path: 'autoDmKeyword',
      code: 'keyword_invalid',
      message: 'Use one word, of letters and digits only.',
    });
  } else if (textLength(keyword) > MAX_AUTO_DM_KEYWORD_LENGTH) {
    errors.push({
      path: 'autoDmKeyword',
      code: 'keyword_too_long',
      message: `Keep the keyword to ${MAX_AUTO_DM_KEYWORD_LENGTH} letters or digits.`,
    });
  }
  const texts = Object.fromEntries(
    KIT_TEXTS.map((field) => [
      field,
      checkText(field, input[field], errors) ?? DEFAULT_KIT_TEXTS[field],
    ]),
  ) as Record<KitText, string>;
  if (errors.length > 0) throw kitInvalid(errors);
  return {
    projectId: current.projectId,
    autoDmKeyword: keyword === '' ? null : keyword,
    ...texts,
    updatedBy: by,
    updatedAt: now,
    version: current.version + 1,
  };
}

/**
 * The member's kit with their changes: each text given is theirs from now on, and null or blank
 * goes back to the template's.
 *
 * @returns the kit, and the texts that changed (none when it is as it was)
 * @throws Validation `kit_invalid`, with `text_too_long` for each text over the limit
 */
export function changeMemberKit(
  kit: MemberKit,
  input: MemberKitInput,
  via: ActorChannel,
  now: Date,
): { readonly kit: MemberKit; readonly changed: readonly KitText[] } {
  const errors: FieldError[] = [];
  const next: Record<KitText, string | null> = {
    dmText: kit.dmText,
    pitchCaption: kit.pitchCaption,
    releaseCaption: kit.releaseCaption,
  };
  for (const field of KIT_TEXTS) {
    const value = input[field];
    if (value !== undefined) next[field] = checkText(field, value, errors);
  }
  if (errors.length > 0) throw kitInvalid(errors);
  const changed = KIT_TEXTS.filter((field) => next[field] !== kit[field]);
  if (changed.length === 0) return { kit, changed };
  return { kit: { ...kit, ...next, via, updatedAt: now }, changed };
}

/**
 * The member's kit with their part posted on release day, at `url`. Posting again moves the link.
 *
 * @throws Validation `release_post_invalid`, with the link's `url_too_long`, `url_invalid` or
 *   `url_not_https` at `url`
 */
export function postRelease(kit: MemberKit, url: string, via: ActorChannel, now: Date): MemberKit {
  const checked = checkWebUrl(url, MAX_RELEASE_POST_URL_LENGTH);
  if (!('url' in checked)) {
    throw new Validation('release_post_invalid', checked.message, [
      { path: 'url', code: checked.code, message: checked.message },
    ]);
  }
  return {
    ...kit,
    releasePostUrl: checked.url,
    releasePostedAt: kit.releasePostUrl === checked.url ? kit.releasePostedAt : now,
    via,
    updatedAt: now,
  };
}

/**
 * A member's own link to the project's page (#92): the page's link with their referral code
 * (#14), so what it brings in counts for them. Null until the page is first opened.
 */
export function memberLink(
  webUrl: string,
  pageToken: string | null,
  refCode: string,
): string | null {
  if (pageToken === null) return null;
  return `${webUrl}/p/${pageToken}?ref=${encodeURIComponent(refCode)}`;
}

/** The text with the member's link wherever it says `{link}`; as it is while there is no link. */
export function withLink(text: string, link: string | null): string {
  return link === null ? text : text.replaceAll(LINK_PLACEHOLDER, link);
}

/** A member's kit as they read it: each text theirs or the template's, with their link in it. */
export interface FilledKit {
  readonly autoDmKeyword: string | null;
  readonly link: string | null;
  readonly pageStatus: PageStatus;
  readonly texts: Readonly<Record<KitText, FilledText>>;
}

/** One of a member's texts. */
export interface FilledText {
  /** Ready to post, with their link in it; `{link}` stays until the page first opens. */
  readonly text: string;
  /** As written, with `{link}` where their link goes: what to edit and send back. */
  readonly written: string;
  /** Whether it is their own, or the template's. */
  readonly own: boolean;
}

export function fillKit(
  template: KitTemplate,
  kit: MemberKit | null,
  link: string | null,
  pageStatus: PageStatus,
): FilledKit {
  const texts = Object.fromEntries(
    KIT_TEXTS.map((field): [KitText, FilledText] => {
      const own = kit?.[field] ?? null;
      const written = own ?? template[field];
      return [field, { text: withLink(written, link), written, own: own !== null }];
    }),
  ) as Record<KitText, FilledText>;
  return { autoDmKeyword: template.autoDmKeyword, link, pageStatus, texts };
}

/**
 * Whether release day's reminder is due for a project now: it is the release date in the
 * project's time zone, from `RELEASE_REMINDER_HOUR` on. A time zone that isn't known is never due.
 */
export function releaseReminderDue(now: Date, timezone: string, releaseDate: string): boolean {
  try {
    const local = localTime(now, timezone);
    return local.day === releaseDate && local.hour >= RELEASE_REMINDER_HOUR;
  } catch {
    return false;
  }
}
