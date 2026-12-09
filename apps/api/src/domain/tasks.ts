import { type FieldError, InvalidState, Validation } from './errors.js';
import type { OwnedResource } from './policies.js';
import { isIsoDate } from './terms.js';
import { cleanLine, cleanText, textLength } from './text.js';
import { nextVersion } from './versioning.js';

/**
 * The board (#19): the project's work, as tasks in columns by status, ordered by rank. `ops`
 * tasks are errands such as booking a venue (#20); `work` tasks make what was agreed.
 */
export const TASK_KINDS = ['work', 'ops'] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

/** The board's columns, in order. */
export const TASK_STATUSES = ['todo', 'in_progress', 'blocked', 'in_review', 'done'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

/** Every status but `done`: the tasks someone still has to work on. */
export const OPEN_STATUSES: readonly TaskStatus[] = TASK_STATUSES.filter(
  (status) => status !== 'done',
);

/** Stands for nobody where an assignee is asked for: the board's filter for unassigned tasks. */
export const UNASSIGNED = 'none';

export const TASK_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export const MAX_TASK_TITLE_LENGTH = 200;
export const MAX_TASK_DESCRIPTION_LENGTH = 20_000;
export const MAX_BLOCKED_REASON_LENGTH = 500;
export const MAX_LABELS = 10;
export const MAX_LABEL_LENGTH = 30;
export const MAX_DELIVERABLE_KEY_LENGTH = 64;

export interface Task {
  readonly id: string;
  readonly projectId: string;
  /** Its number in its project, from 1 and never reused: people call it `T-<number>` (#28). */
  readonly number: number;
  readonly title: string;
  /** Markdown. */
  readonly description: string | null;
  readonly kind: TaskKind;
  /** A current member, or nobody. */
  readonly assigneeId: string | null;
  /** `YYYY-MM-DD`, in the project's time zone. */
  readonly dueDate: string | null;
  readonly status: TaskStatus;
  /** Why it is blocked: set exactly while it is. */
  readonly blockedReason: string | null;
  /** When it last moved into `done`: set exactly while it is done (#31). */
  readonly doneAt: Date | null;
  readonly priority: TaskPriority;
  /** Lowercase, each at most once. */
  readonly labels: readonly string[];
  /** Its place in its column (`ranks.ts`). */
  readonly rank: string;
  /** The agreed deliverable it works towards (#17), by the deliverable's key. */
  readonly deliverableKey: string | null;
  /** Whether it is done only through a submission that passes review (#33–#35). */
  readonly requiresReview: boolean;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly version: number;
}

/**
 * How people and their agents name a task (#28): `T-` and its number in its project, short enough
 * to type in a prompt (`claude "Work on Troupe task T-12"`).
 */
export function taskRef(task: Pick<Task, 'number'>): string {
  return `T-${String(task.number)}`;
}

const TASK_REF = /^T-?(\d{1,9})$/i;

/** The number a reference names: `T-12`, `t-12` or `T12`; null for anything else. */
export function parseTaskRef(text: string): number | null {
  const match = TASK_REF.exec(text.trim());
  const number = match === null ? 0 : Number(match[1]);
  return number >= 1 ? number : null;
}

/**
 * Who a task belongs to under an `own` grant (`policies.ts`): whoever made it, whoever it is
 * assigned to, and anyone else named here (the assignee of one of its checklist items, #20, who
 * may tick that item off).
 */
export function taskOwnership(
  task: Pick<Task, 'createdBy' | 'assigneeId'>,
  ...others: readonly (string | null)[]
): OwnedResource {
  return {
    createdBy: task.createdBy,
    assigneeIds: [task.assigneeId, ...others].filter((id): id is string => id !== null),
  };
}

/** What a member writes about a task; each field left out of a change stays as it is. */
export interface TaskFields {
  readonly title?: string;
  readonly description?: string | null;
  readonly kind?: TaskKind;
  readonly assigneeId?: string | null;
  readonly dueDate?: string | null;
  readonly priority?: TaskPriority;
  readonly labels?: readonly string[];
  readonly deliverableKey?: string | null;
  readonly requiresReview?: boolean;
  /** Only while the task is blocked, and never empty then. */
  readonly blockedReason?: string;
}

/** The fields a task change may set, in the order `task.updated` events list them. */
export const TASK_FIELDS = [
  'title',
  'description',
  'kind',
  'assigneeId',
  'dueDate',
  'priority',
  'labels',
  'deliverableKey',
  'requiresReview',
  'blockedReason',
] as const satisfies readonly (keyof TaskFields)[];
export type TaskField = (typeof TASK_FIELDS)[number];

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

function cleanBlockedReason(value: string, errors: FieldError[]): string | null {
  const reason = cleanText(value);
  if (reason.length === 0) {
    errors.push({
      path: 'blockedReason',
      code: 'blocked_reason_required',
      message: 'Say what the task is waiting for.',
    });
    return null;
  }
  if (textLength(reason) > MAX_BLOCKED_REASON_LENGTH) {
    errors.push({
      path: 'blockedReason',
      code: 'blocked_reason_too_long',
      message: `A reason has at most ${MAX_BLOCKED_REASON_LENGTH} characters.`,
    });
    return null;
  }
  return reason;
}

function cleanLabels(values: readonly string[], errors: FieldError[]): string[] {
  const labels: string[] = [];
  values.forEach((value, index) => {
    const label = cleanLine(value).toLowerCase();
    if (label.length === 0) {
      errors.push({ path: `labels.${index}`, code: 'label_empty', message: 'A label needs text.' });
    } else if (textLength(label) > MAX_LABEL_LENGTH) {
      errors.push({
        path: `labels.${index}`,
        code: 'label_too_long',
        message: `A label has at most ${MAX_LABEL_LENGTH} characters.`,
      });
    } else if (!labels.includes(label)) {
      labels.push(label);
    }
  });
  if (labels.length > MAX_LABELS) {
    errors.push({
      path: 'labels',
      code: 'too_many_labels',
      message: `A task has at most ${MAX_LABELS} labels.`,
    });
  }
  return labels;
}

/**
 * Checks the fields of a task change, normalizing each one given: the title on one line, the
 * description cleaned with its line breaks kept (empty removes it), labels lowercased once each.
 * It does not check the assignee or the deliverable: those depend on the project (the service).
 *
 * @throws Validation `task_invalid`, with a field error (and code) per problem
 */
export function parseTaskFields(input: TaskFields): TaskFields {
  const errors: FieldError[] = [];
  const fields: Mutable<TaskFields> = {};

  if (input.title !== undefined) {
    const title = cleanLine(input.title);
    if (title.length === 0) {
      errors.push({ path: 'title', code: 'title_empty', message: 'Give the task a title.' });
    } else if (textLength(title) > MAX_TASK_TITLE_LENGTH) {
      errors.push({
        path: 'title',
        code: 'title_too_long',
        message: `A title has at most ${MAX_TASK_TITLE_LENGTH} characters.`,
      });
    } else {
      fields.title = title;
    }
  }
  if (input.description !== undefined) {
    const description = input.description === null ? '' : cleanText(input.description);
    if (textLength(description) > MAX_TASK_DESCRIPTION_LENGTH) {
      errors.push({
        path: 'description',
        code: 'description_too_long',
        message: `A description has at most ${MAX_TASK_DESCRIPTION_LENGTH} characters.`,
      });
    } else {
      fields.description = description.length === 0 ? null : description;
    }
  }
  if (input.dueDate !== undefined) {
    if (input.dueDate !== null && !isIsoDate(input.dueDate)) {
      errors.push({
        path: 'dueDate',
        code: 'date_invalid',
        message: 'Use a date such as 2026-05-01.',
      });
    } else {
      fields.dueDate = input.dueDate;
    }
  }
  if (input.labels !== undefined) fields.labels = cleanLabels(input.labels, errors);
  if (input.deliverableKey !== undefined) {
    if (
      input.deliverableKey !== null &&
      (input.deliverableKey.length === 0 ||
        input.deliverableKey.length > MAX_DELIVERABLE_KEY_LENGTH)
    ) {
      errors.push({
        path: 'deliverableKey',
        code: 'deliverable_unknown',
        message: 'Use the key of a deliverable in the current agreement.',
      });
    } else {
      fields.deliverableKey = input.deliverableKey;
    }
  }
  if (input.blockedReason !== undefined) {
    const reason = cleanBlockedReason(input.blockedReason, errors);
    if (reason !== null) fields.blockedReason = reason;
  }
  for (const key of ['kind', 'assigneeId', 'priority', 'requiresReview'] as const) {
    if (input[key] !== undefined) Object.assign(fields, { [key]: input[key] });
  }

  if (errors.length > 0) {
    const message = errors.length === 1 ? errors[0]!.message : 'Some task fields are not valid.';
    throw new Validation('task_invalid', message, errors);
  }
  return fields;
}

/**
 * Checks a move made on the board, by a person, from the task's status to `to`. Review is not
 * theirs to give: a task enters `in_review` when its work is submitted (#33), leaves it when the
 * review ends (#34–#35), and a task that needs review is done only through it.
 *
 * @throws InvalidState `submission_required` into `in_review`; `task_in_review` out of it;
 *   `review_required` into `done` for a task that needs review
 * @throws Validation `task_invalid` (`blocked_reason_required`) into `blocked` without a reason
 */
export function assertManualMove(
  task: Pick<Task, 'status' | 'requiresReview'>,
  to: TaskStatus,
  blockedReason: string | null,
): void {
  if (task.status === 'in_review' && to !== 'in_review') {
    throw new InvalidState('task_in_review', 'The task is in review; its review moves it on.');
  }
  if (to === 'in_review' && task.status !== 'in_review') {
    throw new InvalidState(
      'submission_required',
      'A task goes into review when its work is submitted.',
    );
  }
  if (to === 'done' && task.status !== 'done' && task.requiresReview) {
    throw new InvalidState(
      'review_required',
      'This task is done once its submitted work passes review.',
    );
  }
  if (to === 'blocked' && blockedReason === null) {
    throw new Validation('task_invalid', 'Say what the task is waiting for.', [
      {
        path: 'blockedReason',
        code: 'blocked_reason_required',
        message: 'Say what the task is waiting for.',
      },
    ]);
  }
}

/**
 * Cleans the reason given with a move into `blocked`; anywhere else it is ignored. A reason with
 * no text is no reason (null), which `assertManualMove` refuses.
 *
 * @throws Validation `task_invalid` for a reason that is too long
 */
export function blockedReasonFor(to: TaskStatus, reason: string | null | undefined): string | null {
  if (to !== 'blocked' || reason === undefined || reason === null) return null;
  if (cleanText(reason).length === 0) return null;
  return parseTaskFields({ blockedReason: reason }).blockedReason ?? null;
}

/**
 * The task after a move: its new status and rank, with a reason exactly while blocked. It is done
 * from when it moved into `done`; moving within the column keeps that time.
 */
export function moved(
  task: Task,
  move: {
    readonly status: TaskStatus;
    readonly rank: string;
    readonly blockedReason: string | null;
  },
  at: Date,
): Task {
  return {
    ...task,
    status: move.status,
    rank: move.rank,
    blockedReason: move.status === 'blocked' ? move.blockedReason : null,
    doneAt: move.status !== 'done' ? null : task.status === 'done' ? task.doneAt : at,
    updatedAt: at,
    version: nextVersion(task.version),
  };
}

/**
 * The task after a change of fields, and which fields really changed. A blocked reason may change
 * only while the task is blocked.
 *
 * @throws InvalidState `task_not_blocked` for a reason on a task that is not blocked
 */
export function changed(
  task: Task,
  fields: TaskFields,
  at: Date,
): { readonly task: Task; readonly fields: readonly TaskField[] } {
  if (fields.blockedReason !== undefined && task.status !== 'blocked') {
    throw new InvalidState('task_not_blocked', 'Only a blocked task has a reason to change.');
  }
  const changes = TASK_FIELDS.filter((field) => {
    const value = fields[field];
    if (value === undefined) return false;
    const current = task[field];
    return Array.isArray(value)
      ? JSON.stringify(value) !== JSON.stringify(current)
      : value !== current;
  });
  if (changes.length === 0) return { task, fields: [] };
  const next: Mutable<Task> = { ...task, updatedAt: at, version: nextVersion(task.version) };
  for (const field of changes) Object.assign(next, { [field]: fields[field] });
  return { task: next, fields: changes };
}
