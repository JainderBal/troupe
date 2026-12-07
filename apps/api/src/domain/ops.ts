import { normalizeEmailAddress } from './email.js';
import { type FieldError, InvalidState, Validation } from './errors.js';
import type { Task } from './tasks.js';
import { cleanLine, cleanText, textLength } from './text.js';
import { checkWebUrl } from './urls.js';
import { nextVersion } from './versioning.js';

/**
 * Ops tasks (#20): errands such as booking a venue, renting gear or arranging travel. Besides
 * what every task has, an ops task says what kind of errand it is, how to reach the vendor, what
 * it may cost, and the steps to get it done, as a checklist. The budget note is words only: money
 * moves through shared costs (#42–#45), never through a task.
 */
export const OPS_CATEGORIES = [
  'venue',
  'vendor',
  'travel',
  'equipment',
  'permits',
  'other',
] as const;
export type OpsCategory = (typeof OPS_CATEGORIES)[number];

export const MAX_VENDOR_NAME_LENGTH = 120;
export const MAX_VENDOR_PHONE_LENGTH = 40;
export const MAX_BUDGET_NOTE_LENGTH = 500;
export const MAX_CHECKLIST_ITEMS = 100;
export const MAX_CHECKLIST_TEXT_LENGTH = 200;

/** How to reach an errand's vendor. Only the project's members ever see it. */
export interface VendorContact {
  readonly name: string | null;
  /** Lowercased. */
  readonly email: string | null;
  readonly phone: string | null;
  /** Their site or booking page: an https link. */
  readonly url: string | null;
}

/** What members say about an ops task; null where they say nothing. */
export interface OpsFields {
  readonly category: OpsCategory | null;
  /** A contact with at least one detail, or null. */
  readonly vendor: VendorContact | null;
  /** What it may cost, in words. Never a payment. */
  readonly budgetNote: string | null;
}

/** The parts of an ops task's details, in the order `task.ops_changed` events list them. */
export const OPS_FIELDS = [
  'category',
  'vendor',
  'budgetNote',
] as const satisfies readonly (keyof OpsFields)[];
export type OpsField = (typeof OPS_FIELDS)[number];

/** Details nobody has set. */
export const NO_OPS_FIELDS: OpsFields = { category: null, vendor: null, budgetNote: null };

/** An ops task's details as last set, and by whom. */
export interface OpsDetails extends OpsFields {
  readonly taskId: string;
  readonly projectId: string;
  readonly updatedBy: string;
  readonly updatedAt: Date;
}

/** A vendor's contact as typed: any detail may be left out, null or blank. */
export interface VendorInput {
  readonly name?: string | null;
  readonly email?: string | null;
  readonly phone?: string | null;
  readonly url?: string | null;
}

/** Ops details as typed, every part given (null for nothing). */
export interface OpsInput {
  readonly category: OpsCategory | null;
  readonly vendor: VendorInput | null;
  readonly budgetNote: string | null;
}

/** A phone number as people write one: digits with the usual separators, maybe an extension. */
const PHONE_PATTERN = /^\+?[\d ().-]+(?:(?:ext\.?|x) ?\d+)?$/i;
const MIN_PHONE_DIGITS = 5;

function cleanVendor(input: VendorInput, errors: FieldError[]): VendorContact | null {
  const name = cleanLine(input.name ?? '');
  if (textLength(name) > MAX_VENDOR_NAME_LENGTH) {
    errors.push({
      path: 'vendor.name',
      code: 'vendor_name_too_long',
      message: `A name has at most ${MAX_VENDOR_NAME_LENGTH} characters.`,
    });
  }

  let email: string | null = null;
  const typedEmail = cleanLine(input.email ?? '');
  if (typedEmail !== '') {
    try {
      email = normalizeEmailAddress(typedEmail);
    } catch (error) {
      if (!(error instanceof Validation)) throw error;
      errors.push({
        path: 'vendor.email',
        code: 'email_invalid',
        message: 'Enter an email address such as bookings@example.com.',
      });
    }
  }

  const phone = cleanLine(input.phone ?? '');
  if (textLength(phone) > MAX_VENDOR_PHONE_LENGTH) {
    errors.push({
      path: 'vendor.phone',
      code: 'phone_too_long',
      message: `A phone number has at most ${MAX_VENDOR_PHONE_LENGTH} characters.`,
    });
  } else if (
    phone !== '' &&
    (!PHONE_PATTERN.test(phone) || phone.replace(/\D/g, '').length < MIN_PHONE_DIGITS)
  ) {
    errors.push({
      path: 'vendor.phone',
      code: 'phone_invalid',
      message: 'Enter a phone number such as +44 20 7946 0958.',
    });
  }

  let url: string | null = null;
  const typedUrl = cleanLine(input.url ?? '');
  if (typedUrl !== '') {
    const checked = checkWebUrl(typedUrl);
    if ('code' in checked) errors.push({ path: 'vendor.url', ...checked });
    else url = checked.url;
  }

  const contact: VendorContact = {
    name: name === '' ? null : name,
    email,
    phone: phone === '' ? null : phone,
    url,
  };
  const empty = Object.values(contact).every((value) => value === null);
  return empty ? null : contact;
}

/**
 * Checks ops details, normalizing each part: the vendor's name and phone on one line, the email
 * lowercased, the link an https URL, and the budget note cleaned with its line breaks kept. A
 * blank detail is no detail (null), and a vendor with none is no vendor.
 *
 * @throws Validation `ops_invalid`, with a field error (and code) per problem
 */
export function parseOpsFields(input: OpsInput): OpsFields {
  const errors: FieldError[] = [];
  const vendor = input.vendor === null ? null : cleanVendor(input.vendor, errors);
  let budgetNote: string | null = null;
  if (input.budgetNote !== null) {
    const note = cleanText(input.budgetNote);
    if (textLength(note) > MAX_BUDGET_NOTE_LENGTH) {
      errors.push({
        path: 'budgetNote',
        code: 'budget_note_too_long',
        message: `A budget note has at most ${MAX_BUDGET_NOTE_LENGTH} characters.`,
      });
    } else if (note !== '') {
      budgetNote = note;
    }
  }
  if (errors.length > 0) {
    const message = errors.length === 1 ? errors[0]!.message : 'Some ops details are not valid.';
    throw new Validation('ops_invalid', message, errors);
  }
  return { category: input.category, vendor, budgetNote };
}

function sameVendor(a: VendorContact | null, b: VendorContact | null): boolean {
  if (a === null || b === null) return a === b;
  return a.name === b.name && a.email === b.email && a.phone === b.phone && a.url === b.url;
}

/** The parts of the details that `next` changes, from what is set now (null: nothing yet). */
export function opsChanges(current: OpsFields | null, next: OpsFields): OpsField[] {
  const before = current ?? NO_OPS_FIELDS;
  return OPS_FIELDS.filter((field) =>
    field === 'vendor' ? !sameVendor(before.vendor, next.vendor) : before[field] !== next[field],
  );
}

/**
 * Only ops tasks have ops details and a checklist. A task whose kind changes to `work` keeps
 * them, out of sight, until it is an ops task again.
 *
 * @throws InvalidState `task_not_ops`
 */
export function assertOpsTask(task: Pick<Task, 'kind'>): void {
  if (task.kind !== 'ops') {
    throw new InvalidState('task_not_ops', 'Only ops tasks have ops details and a checklist.');
  }
}

/** One step of an ops task's checklist. */
export interface ChecklistItem {
  readonly id: string;
  readonly projectId: string;
  readonly taskId: string;
  readonly text: string;
  readonly done: boolean;
  /** Who checked it off, and when: set exactly while it is done. */
  readonly doneBy: string | null;
  readonly doneAt: Date | null;
  /** A current member, or nobody. */
  readonly assigneeId: string | null;
  /** Its place in the checklist (`ranks.ts`). */
  readonly rank: string;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly version: number;
}

/** What a member writes about a checklist item; each field left out stays as it is. */
export interface ChecklistItemFields {
  readonly text?: string;
  readonly done?: boolean;
  readonly assigneeId?: string | null;
}

/** The fields an item change may set, in the order checklist events list them. */
export const CHECKLIST_ITEM_FIELDS = [
  'text',
  'done',
  'assigneeId',
] as const satisfies readonly (keyof ChecklistItemFields)[];
export type ChecklistItemField = (typeof CHECKLIST_ITEM_FIELDS)[number];

/** A problem with one field of a checklist item: 422 `checklist_item_invalid`. */
export function checklistItemInvalid(path: string, code: string, message: string): Validation {
  return new Validation('checklist_item_invalid', message, [{ path, code, message }]);
}

/**
 * Checks the fields of a new or changed checklist item, with the text on one line. It does not
 * check the assignee: that depends on the project (the service).
 *
 * @throws Validation `checklist_item_invalid`
 */
export function parseChecklistItemFields(input: ChecklistItemFields): ChecklistItemFields {
  let text: string | undefined;
  if (input.text !== undefined) {
    text = cleanLine(input.text);
    if (text === '') throw checklistItemInvalid('text', 'text_empty', 'Say what needs doing.');
    if (textLength(text) > MAX_CHECKLIST_TEXT_LENGTH) {
      throw checklistItemInvalid(
        'text',
        'text_too_long',
        `An item has at most ${MAX_CHECKLIST_TEXT_LENGTH} characters.`,
      );
    }
  }
  return {
    ...(text === undefined ? {} : { text }),
    ...(input.done === undefined ? {} : { done: input.done }),
    ...(input.assigneeId === undefined ? {} : { assigneeId: input.assigneeId }),
  };
}

/** @throws InvalidState `checklist_full` when a checklist of `count` items has no room left */
export function assertRoomForItem(count: number): void {
  if (count >= MAX_CHECKLIST_ITEMS) {
    throw new InvalidState(
      'checklist_full',
      `A checklist has at most ${MAX_CHECKLIST_ITEMS} items.`,
    );
  }
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/**
 * The item after a change of fields by `by`, and which fields really changed. Checking it off
 * records who did and when; unchecking it clears both.
 */
export function changedItem(
  item: ChecklistItem,
  fields: ChecklistItemFields,
  by: string,
  at: Date,
): { readonly item: ChecklistItem; readonly fields: readonly ChecklistItemField[] } {
  const changes = CHECKLIST_ITEM_FIELDS.filter(
    (field) => fields[field] !== undefined && fields[field] !== item[field],
  );
  if (changes.length === 0) return { item, fields: [] };
  const next: Mutable<ChecklistItem> = {
    ...item,
    updatedAt: at,
    version: nextVersion(item.version),
  };
  for (const field of changes) Object.assign(next, { [field]: fields[field] });
  if (changes.includes('done')) {
    next.doneBy = next.done ? by : null;
    next.doneAt = next.done ? at : null;
  }
  return { item: next, fields: changes };
}

/** The item in a new place in its checklist. */
export function movedItem(item: ChecklistItem, rank: string, at: Date): ChecklistItem {
  return { ...item, rank, updatedAt: at, version: nextVersion(item.version) };
}
