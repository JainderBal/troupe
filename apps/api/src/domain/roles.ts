import { type FieldError, Validation } from './errors.js';
import { type Currency, isCurrency, MAX_ABS_CENTS, SUPPORTED_CURRENCIES } from './money.js';
import { cleanLine, cleanText, textLength } from './text.js';
import { nextVersion } from './versioning.js';

/**
 * Open roles (#91): what a pitch asks for, by skill rather than by following, each saying up
 * front what it pays. Owners write them; members and their Claude Code read them. The project page
 * (#92) shows the open ones, and applications (#93) come in against them.
 */

/** An open role takes applications; a closed one is off the project page and takes none. */
export const ROLE_STATUSES = ['open', 'closed'] as const;
export type RoleStatus = (typeof ROLE_STATUSES)[number];

export const PAY_KINDS = ['share', 'fixed', 'credit'] as const;
export type PayKind = (typeof PAY_KINDS)[number];

/**
 * What a role offers each person in it, in Troupe's money units (ADR 0002): a share of what the
 * project makes, in basis points; a fixed amount, in cents; or a credit, and no money. Everything
 * is paid at the end, from what the project brings in. An offer is not yet anyone's pay: each
 * member's pay is agreed in the terms (#95).
 */
export type Pay =
  | { readonly kind: 'share'; readonly bps: number }
  | { readonly kind: 'fixed'; readonly cents: number; readonly currency: Currency }
  | { readonly kind: 'credit' };

/** Pay as a caller sends it: the currency still to check. */
export type PayInput =
  | { readonly kind: 'share'; readonly bps: number }
  | { readonly kind: 'fixed'; readonly cents: number; readonly currency: string }
  | { readonly kind: 'credit' };

export interface Role {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly description: string | null;
  readonly pay: Pay;
  /** How many people the role takes. */
  readonly slots: number;
  /** Whether only adults may apply: always so for a paid or in-person role. */
  readonly adultsOnly: boolean;
  readonly inPerson: boolean;
  /** Where the work is: needed for an in-person role, optional for one done from anywhere. */
  readonly location: string | null;
  /** What applicants answer, in order (#93). */
  readonly questions: readonly string[];
  /** Whether an application needs a video link: why they're interested, what they could do. */
  readonly videoRequired: boolean;
  readonly status: RoleStatus;
  /** Where it comes in the project's roles: a fractional rank (`domain/ranks.ts`, ADR 0014). */
  readonly position: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly version: number;
}

/** What an owner writes about a role: everything but its place, its status and its record. */
export type RoleDetails = Pick<
  Role,
  | 'title'
  | 'description'
  | 'pay'
  | 'slots'
  | 'adultsOnly'
  | 'inPerson'
  | 'location'
  | 'questions'
  | 'videoRequired'
>;

/** What an owner writes about a role, in the order a change lists them. */
export const ROLE_FIELDS = [
  'title',
  'description',
  'pay',
  'slots',
  'adultsOnly',
  'inPerson',
  'location',
  'questions',
  'videoRequired',
] as const satisfies readonly (keyof RoleDetails)[];
export type RoleField = (typeof ROLE_FIELDS)[number];

/** Role fields a caller writes; each one left out of a change stays as it is. */
export interface RoleFields {
  readonly title?: string;
  /** `null` (or only whitespace) removes it. */
  readonly description?: string | null;
  readonly pay?: PayInput;
  readonly slots?: number;
  readonly adultsOnly?: boolean;
  readonly inPerson?: boolean;
  /** `null` (or only whitespace) removes it. */
  readonly location?: string | null;
  readonly questions?: readonly string[];
  readonly videoRequired?: boolean;
}

export type NewRoleInput = RoleFields & { readonly title: string; readonly pay: PayInput };

export const MAX_ROLE_TITLE_LENGTH = 80;
export const MAX_ROLE_DESCRIPTION_LENGTH = 2_000;
export const MAX_ROLE_LOCATION_LENGTH = 120;
export const MAX_ROLE_QUESTIONS = 5;
export const MAX_ROLE_QUESTION_LENGTH = 300;
export const MIN_ROLE_SLOTS = 1;
export const MAX_ROLE_SLOTS = 20;
/** The most roles a project keeps, open or closed, so its list needs no pages. */
export const MAX_ROLES = 50;
/** All of what a project makes: a share is at most this, and so are the open roles' together. */
export const ALL_SHARES_BPS = 10_000;

/** What a new role is unless the owner says otherwise. */
const NEW_ROLE: Omit<RoleDetails, 'title' | 'pay'> = {
  description: null,
  slots: 1,
  adultsOnly: false,
  inPerson: false,
  location: null,
  questions: [],
  videoRequired: true,
};

export function roleInvalid(errors: readonly FieldError[]): Validation {
  const message = errors.length === 1 ? errors[0]!.message : 'Some role fields are not valid.';
  return new Validation('role_invalid', message, errors);
}

/**
 * Checks a change to a role's fields, each one on its own: the title and location on one line, the
 * description with its line breaks kept, the currency in its lowercase code. The rules across
 * fields need the whole role, so `applyRoleChanges` checks them.
 *
 * @throws Validation `role_invalid` with every broken rule
 */
export function parseRoleChanges(input: RoleFields): Partial<RoleDetails> {
  const errors: FieldError[] = [];
  const fields: { -readonly [K in keyof RoleDetails]?: RoleDetails[K] } = {};

  if (input.title !== undefined) {
    const title = cleanLine(input.title);
    if (title.length === 0) {
      errors.push({ path: 'title', code: 'title_empty', message: 'A role needs a title.' });
    } else if (textLength(title) > MAX_ROLE_TITLE_LENGTH) {
      errors.push({
        path: 'title',
        code: 'title_too_long',
        message: `A role's title has at most ${MAX_ROLE_TITLE_LENGTH} characters.`,
      });
    } else {
      fields.title = title;
    }
  }

  if (input.description !== undefined) {
    const description = input.description === null ? '' : cleanText(input.description);
    if (textLength(description) > MAX_ROLE_DESCRIPTION_LENGTH) {
      errors.push({
        path: 'description',
        code: 'description_too_long',
        message: `A role's description has at most ${MAX_ROLE_DESCRIPTION_LENGTH} characters.`,
      });
    } else {
      fields.description = description.length === 0 ? null : description;
    }
  }

  if (input.pay !== undefined) {
    const pay = parsePay(input.pay, errors);
    if (pay !== null) fields.pay = pay;
  }

  if (input.slots !== undefined) {
    const { slots } = input;
    if (!Number.isInteger(slots) || slots < MIN_ROLE_SLOTS || slots > MAX_ROLE_SLOTS) {
      errors.push({
        path: 'slots',
        code: 'slots_invalid',
        message: `A role takes ${MIN_ROLE_SLOTS} to ${MAX_ROLE_SLOTS} people.`,
      });
    } else {
      fields.slots = slots;
    }
  }

  if (input.location !== undefined) {
    const location = input.location === null ? '' : cleanLine(input.location);
    if (textLength(location) > MAX_ROLE_LOCATION_LENGTH) {
      errors.push({
        path: 'location',
        code: 'location_too_long',
        message: `A location has at most ${MAX_ROLE_LOCATION_LENGTH} characters.`,
      });
    } else {
      fields.location = location.length === 0 ? null : location;
    }
  }

  if (input.questions !== undefined) fields.questions = cleanQuestions(input.questions, errors);

  for (const key of ['adultsOnly', 'inPerson', 'videoRequired'] as const) {
    const value = input[key];
    if (value !== undefined) fields[key] = value;
  }

  if (errors.length > 0) throw roleInvalid(errors);
  return fields;
}

function parsePay(input: PayInput, errors: FieldError[]): Pay | null {
  switch (input.kind) {
    case 'share': {
      const { bps } = input;
      if (!Number.isInteger(bps) || bps < 1 || bps > ALL_SHARES_BPS) {
        errors.push({
          path: 'pay.bps',
          code: 'share_invalid',
          message: `A share is 1 to ${ALL_SHARES_BPS} basis points, where 100 is 1%.`,
        });
        return null;
      }
      return { kind: 'share', bps };
    }
    case 'fixed': {
      const { cents } = input;
      const currency = input.currency.trim().toLowerCase();
      const valid = Number.isInteger(cents) && cents >= 1 && cents <= MAX_ABS_CENTS;
      if (!valid) {
        errors.push({
          path: 'pay.cents',
          code: 'amount_invalid',
          message: 'A fixed amount is a whole number of cents, above nothing.',
        });
      }
      if (!isCurrency(currency)) {
        errors.push({
          path: 'pay.currency',
          code: 'unsupported_currency',
          message: `Use one of: ${SUPPORTED_CURRENCIES.join(', ')}.`,
        });
        return null;
      }
      return valid ? { kind: 'fixed', cents, currency } : null;
    }
    case 'credit':
      return { kind: 'credit' };
  }
}

function cleanQuestions(input: readonly string[], errors: FieldError[]): string[] {
  const questions: string[] = [];
  input.forEach((value, index) => {
    const question = cleanLine(value);
    if (question.length === 0) {
      errors.push({
        path: `questions.${index}`,
        code: 'question_empty',
        message: 'A question needs text.',
      });
    } else if (textLength(question) > MAX_ROLE_QUESTION_LENGTH) {
      errors.push({
        path: `questions.${index}`,
        code: 'question_too_long',
        message: `A question has at most ${MAX_ROLE_QUESTION_LENGTH} characters.`,
      });
    } else {
      questions.push(question);
    }
  });
  if (input.length > MAX_ROLE_QUESTIONS) {
    errors.push({
      path: 'questions',
      code: 'too_many_questions',
      message: `A role asks at most ${MAX_ROLE_QUESTIONS} questions.`,
    });
  }
  return questions;
}

/** Whether a role must be for adults only: one that pays, or one in person. */
export function needsAdults(role: Pick<Role, 'pay' | 'inPerson'>): boolean {
  return role.pay.kind !== 'credit' || role.inPerson;
}

/**
 * The rules across a role's fields. An in-person role says where. A paid or in-person role is
 * for adults only: it becomes so by itself, and turning that off is refused.
 */
function settle(role: RoleDetails, adultsOnlyGiven: boolean | undefined): RoleDetails {
  const errors: FieldError[] = [];
  if (role.inPerson && role.location === null) {
    errors.push({
      path: 'location',
      code: 'location_required',
      message: 'Say where an in-person role works.',
    });
  }
  const adults = needsAdults(role);
  if (adults && adultsOnlyGiven === false) {
    errors.push({
      path: 'adultsOnly',
      code: 'adults_only_required',
      message: 'A paid or in-person role is for adults only.',
    });
  }
  if (errors.length > 0) throw roleInvalid(errors);
  return adults ? { ...role, adultsOnly: true } : role;
}

/**
 * A new role's details: what the owner gave, the defaults for the rest (one slot, done from
 * anywhere, a video asked for), and the rules across fields.
 *
 * @throws Validation `role_invalid` with every broken rule
 */
export function parseNewRole(input: NewRoleInput): RoleDetails {
  const { title, pay, ...given } = parseRoleChanges(input);
  // Both were given, and the parse throws for either when it is not valid.
  if (title === undefined || pay === undefined)
    throw new Error('a new role keeps its title and pay');
  return settle({ ...NEW_ROLE, ...given, title, pay }, input.adultsOnly);
}

/**
 * The role's details once `changes` (from `parseRoleChanges`) are made, with the rules across
 * fields checked on the whole. A role that stops paying keeps `adultsOnly` until an owner turns
 * it off.
 *
 * @throws Validation `role_invalid` (`location_required`, `adults_only_required`)
 */
export function applyRoleChanges(role: RoleDetails, changes: Partial<RoleDetails>): RoleDetails {
  return settle({ ...role, ...changes }, changes.adultsOnly);
}

/**
 * The role once `changes` (from `parseRoleChanges`) are made, and the fields that now differ: a
 * role that turns adults-only by itself lists `adultsOnly` too. A change that changes nothing
 * leaves the role as it is, at its version.
 *
 * @throws Validation `role_invalid` (`location_required`, `adults_only_required`)
 */
export function changedRole(
  role: Role,
  changes: Partial<RoleDetails>,
  at: Date,
): { readonly role: Role; readonly fields: readonly RoleField[] } {
  const next = applyRoleChanges(role, changes);
  const fields = ROLE_FIELDS.filter((field) => differs(field, next, role));
  if (fields.length === 0) return { role, fields };
  return { role: { ...role, ...next, updatedAt: at, version: nextVersion(role.version) }, fields };
}

function differs(field: RoleField, next: RoleDetails, current: RoleDetails): boolean {
  if (field === 'pay') return !samePay(next.pay, current.pay);
  if (field === 'questions') {
    const [now, before] = [next.questions, current.questions];
    return (
      now.length !== before.length || now.some((question, index) => question !== before[index])
    );
  }
  return next[field] !== current[field];
}

function samePay(a: Pay, b: Pay): boolean {
  switch (a.kind) {
    case 'share':
      return b.kind === 'share' && a.bps === b.bps;
    case 'fixed':
      return b.kind === 'fixed' && a.cents === b.cents && a.currency === b.currency;
    case 'credit':
      return b.kind === 'credit';
  }
}

/**
 * What an open role offers in shares, across its slots: a share is what each person in the role
 * gets, so a role offers it once a slot. A closed role offers nothing.
 */
export function sharesOffered(role: Pick<Role, 'pay' | 'slots' | 'status'>): number {
  return role.status === 'open' && role.pay.kind === 'share' ? role.pay.bps * role.slots : 0;
}

/**
 * Checks that the project's open roles, with `role` as it would be, offer at most all of what
 * the project makes in shares.
 *
 * @throws Validation `role_invalid` (`shares_over_total`)
 */
export function assertSharesFit(
  roles: readonly Pick<Role, 'id' | 'pay' | 'slots' | 'status'>[],
  role: Pick<Role, 'id' | 'pay' | 'slots' | 'status'>,
): void {
  const others = roles
    .filter(({ id }) => id !== role.id)
    .reduce((total, other) => total + sharesOffered(other), 0);
  if (others + sharesOffered(role) <= ALL_SHARES_BPS) return;
  const room = Math.max(0, ALL_SHARES_BPS - others);
  throw roleInvalid([
    {
      path: 'pay.bps',
      code: 'shares_over_total',
      message:
        `The other open roles offer ${percent(others)} of what the project makes, so this one ` +
        `can offer at most ${percent(room)} across its slots.`,
    },
  ]);
}

/** Basis points as people read them: 1,250 is 12.5%. */
function percent(bps: number): string {
  return `${bps / 100}%`;
}

/** The role with this status: as it is when it has it already. */
export function withStatus(role: Role, status: RoleStatus, at: Date): Role {
  if (role.status === status) return role;
  return { ...role, status, updatedAt: at, version: nextVersion(role.version) };
}
