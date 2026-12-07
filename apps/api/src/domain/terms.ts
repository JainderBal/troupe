import { type FieldError, InvalidState, Validation } from './errors.js';
import { Split } from './split.js';
import { cleanText, textLength } from './text.js';

/**
 * Terms (#16): what the creators agree on before work starts — the dates, who delivers what, and
 * how revenue is split. A member proposes; the others accept, decline, or counter with a new
 * version. When every member has accepted one version, it becomes the agreement (#17).
 *
 * People in terms are user ids: a user has one membership per project, kept after they leave.
 */
export const PROPOSAL_STATUSES = [
  'open',
  'superseded',
  'accepted',
  'declined',
  'withdrawn',
  'cancelled',
] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];
export type ClosedStatus = Exclude<ProposalStatus, 'open'>;

export const MAX_DELIVERABLES = 50;
export const MAX_DELIVERABLE_LENGTH = 500;
export const MAX_QUANTITY = 1_000;
export const MAX_TERMS_NOTES_LENGTH = 5_000;

export interface Deliverable {
  /** Stays the same across versions, so a diff tells a changed deliverable from a new one. */
  readonly key: string;
  /** The member who delivers it. */
  readonly userId: string;
  readonly description: string;
  readonly quantity: number;
  /** `YYYY-MM-DD`, in the project's time zone. */
  readonly dueDate: string | null;
}

/** A member's share of the revenue, in basis points (10,000 = 100%). */
export interface SplitLine {
  readonly userId: string;
  readonly bps: number;
}

export interface Terms {
  /** `YYYY-MM-DD`, in the project's time zone. */
  readonly startDate: string | null;
  readonly endDate: string | null;
  readonly notes: string | null;
  readonly deliverables: readonly Deliverable[];
  /** Every member, in the order the proposer gave. */
  readonly split: readonly SplitLine[];
}

export interface Acceptance {
  readonly userId: string;
  readonly acceptedAt: Date;
}

export interface TermsProposal extends Terms {
  readonly id: string;
  readonly projectId: string;
  /** 1, 2, 3, … within the project. */
  readonly version: number;
  /** The version this one answers or builds on, if any. */
  readonly parentVersion: number | null;
  readonly proposedBy: string;
  readonly status: ProposalStatus;
  /** Who has accepted this version: the proposer from the start. */
  readonly acceptances: readonly Acceptance[];
  readonly createdAt: Date;
  /** When it stopped being open. */
  readonly closedAt: Date | null;
}

export interface DeliverableInput {
  /** A deliverable of the version this one builds on; left out for a new deliverable. */
  readonly key?: string;
  readonly userId: string;
  readonly description: string;
  /** Default 1. */
  readonly quantity?: number;
  readonly dueDate?: string | null;
}

export interface TermsInput {
  readonly startDate?: string | null;
  readonly endDate?: string | null;
  readonly notes?: string | null;
  readonly deliverables: readonly DeliverableInput[];
  readonly split: readonly SplitLine[];
}

/** What a proposal is checked against. */
export interface TermsRules {
  /** The project's current members: the split covers exactly them, and they deliver. */
  readonly memberIds: readonly string[];
  /** Keys of the deliverables in the version built on. */
  readonly knownKeys: ReadonlySet<string>;
  /** Makes the key of a new deliverable. */
  readonly newKey: () => string;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar date written `YYYY-MM-DD`. */
export function isIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

function dateField(
  value: string | null | undefined,
  path: string,
  errors: FieldError[],
): string | null {
  if (value === undefined || value === null) return null;
  if (isIsoDate(value)) return value;
  errors.push({ path, code: 'date_invalid', message: 'Use a date such as 2026-05-01.' });
  return null;
}

/**
 * Checks proposed terms against the project's members and the version they build on, and
 * normalizes them: text cleaned, new deliverables given keys, quantities defaulted to 1.
 *
 * @throws Validation `terms_invalid`, with a field error (and code) per problem
 */
export function parseTerms(input: TermsInput, rules: TermsRules): Terms {
  const errors: FieldError[] = [];
  const members = new Set(rules.memberIds);

  const startDate = dateField(input.startDate, 'startDate', errors);
  const endDate = dateField(input.endDate, 'endDate', errors);
  if (startDate !== null && endDate !== null && endDate < startDate) {
    errors.push({
      path: 'endDate',
      code: 'end_before_start',
      message: 'The end date comes before the start date.',
    });
  }

  const notes = input.notes === undefined || input.notes === null ? '' : cleanText(input.notes);
  if (textLength(notes) > MAX_TERMS_NOTES_LENGTH) {
    errors.push({
      path: 'notes',
      code: 'notes_too_long',
      message: `Notes have at most ${MAX_TERMS_NOTES_LENGTH} characters.`,
    });
  }

  if (input.deliverables.length > MAX_DELIVERABLES) {
    errors.push({
      path: 'deliverables',
      code: 'too_many_deliverables',
      message: `Terms list at most ${MAX_DELIVERABLES} deliverables.`,
    });
  }
  const keys = new Set<string>();
  const deliverables = input.deliverables.map((item, index): Deliverable => {
    const at = `deliverables.${index}`;
    if (item.key !== undefined) {
      if (!rules.knownKeys.has(item.key)) {
        errors.push({
          path: `${at}.key`,
          code: 'deliverable_unknown',
          message: 'Only deliverables of the version you build on have a key; leave it out.',
        });
      } else if (keys.has(item.key)) {
        errors.push({
          path: `${at}.key`,
          code: 'deliverable_repeated',
          message: 'Each deliverable appears once.',
        });
      }
    }
    const key = item.key ?? rules.newKey();
    keys.add(key);
    if (!members.has(item.userId)) {
      errors.push({
        path: `${at}.userId`,
        code: 'not_a_member',
        message: 'Deliverables are for members of the project.',
      });
    }
    const description = cleanText(item.description);
    if (description.length === 0) {
      errors.push({
        path: `${at}.description`,
        code: 'description_empty',
        message: 'Say what will be delivered.',
      });
    } else if (textLength(description) > MAX_DELIVERABLE_LENGTH) {
      errors.push({
        path: `${at}.description`,
        code: 'description_too_long',
        message: `A deliverable has at most ${MAX_DELIVERABLE_LENGTH} characters.`,
      });
    }
    const quantity = item.quantity ?? 1;
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) {
      errors.push({
        path: `${at}.quantity`,
        code: 'quantity_invalid',
        message: `A quantity is a whole number from 1 to ${MAX_QUANTITY}.`,
      });
    }
    return {
      key,
      userId: item.userId,
      description,
      quantity,
      dueDate: dateField(item.dueDate, `${at}.dueDate`, errors),
    };
  });

  errors.push(...splitErrors(input.split, members));

  if (errors.length > 0) {
    const message = errors.length === 1 ? errors[0]!.message : 'Some of the terms are not valid.';
    throw new Validation('terms_invalid', message, errors);
  }
  return {
    startDate,
    endDate,
    notes: notes.length === 0 ? null : notes,
    deliverables,
    split: input.split.map(({ userId, bps }) => ({ userId, bps })),
  };
}

/** A split must be valid basis points adding up to 10,000, with a line for every member. */
function splitErrors(split: readonly SplitLine[], members: ReadonlySet<string>): FieldError[] {
  const errors: FieldError[] = [];
  try {
    Split.of(split.map(({ userId, bps }) => ({ key: userId, bps })));
  } catch (error) {
    if (!(error instanceof Validation)) throw error;
    errors.push(
      ...error.fieldErrors.map((field) => ({
        path: field.path.replace(/^shares/, 'split').replace(/\.key$/, '.userId'),
        code: field.code ?? 'split_invalid',
        message:
          field.code === 'share_repeated'
            ? 'Each member appears once in the split.'
            : field.message,
      })),
    );
  }
  split.forEach((line, index) => {
    if (!members.has(line.userId)) {
      errors.push({
        path: `split.${index}.userId`,
        code: 'not_a_member',
        message: 'Only members of the project share in it.',
      });
    }
  });
  const listed = new Set(split.map(({ userId }) => userId));
  for (const member of members) {
    if (!listed.has(member)) {
      errors.push({
        path: 'split',
        code: 'member_missing',
        message: 'Give every member a share, even 0 basis points.',
      });
    }
  }
  return errors;
}

/** Members in the split who have not accepted yet. */
export function awaitingAcceptance(proposal: TermsProposal): string[] {
  const accepted = new Set(proposal.acceptances.map(({ userId }) => userId));
  return proposal.split.map(({ userId }) => userId).filter((userId) => !accepted.has(userId));
}

/** Whether the proposal's split names exactly these members, so it can still be agreed. */
export function coversMembers(proposal: Terms, memberIds: readonly string[]): boolean {
  const listed = new Set(proposal.split.map(({ userId }) => userId));
  return listed.size === memberIds.length && memberIds.every((id) => listed.has(id));
}

const CLOSED_MESSAGES: Readonly<Record<ClosedStatus, string>> = {
  superseded: 'A newer version replaced this one. Answer the open version instead.',
  accepted: 'Everyone already accepted this version.',
  declined: 'This version was declined.',
  withdrawn: 'This version was withdrawn.',
  cancelled: 'This version was cancelled when the members changed. Propose again.',
};

/**
 * Checks that the proposal can still be answered.
 *
 * @throws InvalidState `proposal_<status>`, for example `proposal_superseded`
 */
export function assertOpen(proposal: TermsProposal): void {
  if (proposal.status === 'open') return;
  throw new InvalidState(`proposal_${proposal.status}`, CLOSED_MESSAGES[proposal.status], {
    details: { status: proposal.status, version: proposal.version },
  });
}

export interface Change<T> {
  readonly from: T;
  readonly to: T;
}

export const DELIVERABLE_FIELDS = ['userId', 'description', 'quantity', 'dueDate'] as const;
export type DeliverableField = (typeof DELIVERABLE_FIELDS)[number];

export interface DeliverableDiff {
  readonly key: string;
  readonly change: 'added' | 'removed' | 'changed';
  readonly from: Deliverable | null;
  readonly to: Deliverable | null;
  /** The fields that differ, for a changed deliverable. */
  readonly fields: readonly DeliverableField[];
}

/** A member whose share differs; a member missing from one side has 0 there. */
export interface SplitDiff {
  readonly userId: string;
  readonly from: number;
  readonly to: number;
}

/** What changed from one version of the terms to another. Unchanged parts are left out. */
export interface TermsDiff {
  readonly startDate: Change<string | null> | null;
  readonly endDate: Change<string | null> | null;
  readonly notes: Change<string | null> | null;
  /** In the order of `to`, then what was removed in the order of `from`. */
  readonly deliverables: readonly DeliverableDiff[];
  /** In the order of `to`, then members only `from` had. */
  readonly split: readonly SplitDiff[];
}

function change<T>(from: T, to: T): Change<T> | null {
  return from === to ? null : { from, to };
}

export function diffTerms(from: Terms, to: Terms): TermsDiff {
  const before = new Map(from.deliverables.map((item) => [item.key, item]));
  const after = new Set(to.deliverables.map(({ key }) => key));
  const deliverables: DeliverableDiff[] = [];
  for (const item of to.deliverables) {
    const old = before.get(item.key);
    if (old === undefined) {
      deliverables.push({ key: item.key, change: 'added', from: null, to: item, fields: [] });
      continue;
    }
    const fields = DELIVERABLE_FIELDS.filter((field) => old[field] !== item[field]);
    if (fields.length > 0) {
      deliverables.push({ key: item.key, change: 'changed', from: old, to: item, fields });
    }
  }
  for (const item of from.deliverables) {
    if (!after.has(item.key)) {
      deliverables.push({ key: item.key, change: 'removed', from: item, to: null, fields: [] });
    }
  }

  const shares = new Map(from.split.map(({ userId, bps }) => [userId, bps]));
  const split: SplitDiff[] = [];
  for (const line of to.split) {
    const old = shares.get(line.userId) ?? 0;
    if (old !== line.bps) split.push({ userId: line.userId, from: old, to: line.bps });
    shares.delete(line.userId);
  }
  for (const [userId, bps] of shares) {
    if (bps !== 0) split.push({ userId, from: bps, to: 0 });
  }

  return {
    startDate: change(from.startDate, to.startDate),
    endDate: change(from.endDate, to.endDate),
    notes: change(from.notes, to.notes),
    deliverables,
    split,
  };
}
