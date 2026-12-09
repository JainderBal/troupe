import { describe, expect, it } from 'vitest';
import { DomainError, InvalidState, Validation } from './errors.js';
import {
  assertManualMove,
  blockedReasonFor,
  changed,
  MAX_BLOCKED_REASON_LENGTH,
  MAX_LABEL_LENGTH,
  MAX_LABELS,
  MAX_TASK_DESCRIPTION_LENGTH,
  MAX_TASK_TITLE_LENGTH,
  moved,
  OPEN_STATUSES,
  parseTaskFields,
  parseTaskRef,
  type Task,
  taskRef,
  type TaskStatus,
} from './tasks.js';

const AT = new Date('2026-03-01T09:00:00.000Z');
const LATER = new Date('2026-03-02T09:00:00.000Z');

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: '00000000-0000-7000-8000-000000000001',
    projectId: '00000000-0000-7000-8000-0000000000aa',
    number: 1,
    title: 'Cut the trailer',
    description: null,
    kind: 'work',
    assigneeId: null,
    dueDate: null,
    status: 'todo',
    blockedReason: null,
    doneAt: null,
    priority: 'normal',
    labels: [],
    rank: 'i',
    deliverableKey: null,
    requiresReview: false,
    createdBy: '00000000-0000-7000-8000-000000000002',
    createdAt: AT,
    updatedAt: AT,
    version: 1,
    ...overrides,
  };
}

/** The error it threw, or a failure if it did not throw. */
function thrown(work: () => unknown): DomainError {
  try {
    work();
  } catch (error) {
    expect(error).toBeInstanceOf(DomainError);
    return error as DomainError;
  }
  throw new Error('expected it to throw');
}

/** The field errors' paths and codes of a `task_invalid` error. */
function problems(work: () => unknown): [string, string | undefined][] {
  const error = thrown(work);
  expect(error).toBeInstanceOf(Validation);
  expect(error.code).toBe('task_invalid');
  return (error as Validation).fieldErrors.map(({ path, code }) => [path, code]);
}

describe('task statuses', () => {
  it('counts every status but done as open', () => {
    expect(OPEN_STATUSES).toEqual(['todo', 'in_progress', 'blocked', 'in_review']);
  });
});

describe('task references', () => {
  it('names a task by its number in its project', () => {
    expect(taskRef(task({ number: 12 }))).toBe('T-12');
  });

  it('reads the forms people type, and nothing else', () => {
    for (const text of ['T-12', 't-12', 'T12', ' T-12 ']) expect(parseTaskRef(text)).toBe(12);
    for (const text of ['', '12', 'T-', 'T-0', 'T-012x', 'T--12', 'task 12', 'T-1234567890']) {
      expect(parseTaskRef(text)).toBeNull();
    }
    expect(parseTaskRef('T-007')).toBe(7);
  });
});

describe('parseTaskFields', () => {
  it('cleans each field it is given and leaves out the rest', () => {
    expect(
      parseTaskFields({
        title: '  Cut\nthe   trailer ',
        description: '  First pass.\r\nThen colour.  ',
        kind: 'ops',
        assigneeId: null,
        dueDate: '2026-05-01',
        priority: 'high',
        labels: ['Edit', ' edit ', 'B-roll'],
        deliverableKey: 'film',
        requiresReview: true,
        blockedReason: ' Waiting on footage ',
      }),
    ).toEqual({
      title: 'Cut the trailer',
      description: 'First pass.\nThen colour.',
      kind: 'ops',
      assigneeId: null,
      dueDate: '2026-05-01',
      priority: 'high',
      labels: ['edit', 'b-roll'],
      deliverableKey: 'film',
      requiresReview: true,
      blockedReason: 'Waiting on footage',
    });
    expect(parseTaskFields({})).toEqual({});
  });

  it.each([
    [{ description: ' \n ' }, { description: null }],
    [{ description: null }, { description: null }],
    [{ dueDate: null }, { dueDate: null }],
    [{ deliverableKey: null }, { deliverableKey: null }],
    [{ labels: [] }, { labels: [] }],
  ])('clears a field with %j', (input, expected) => {
    expect(parseTaskFields(input)).toEqual(expected);
  });

  it('takes the longest text each field allows', () => {
    const fields = parseTaskFields({
      title: 't'.repeat(MAX_TASK_TITLE_LENGTH),
      description: 'd'.repeat(MAX_TASK_DESCRIPTION_LENGTH),
      labels: Array.from({ length: MAX_LABELS }, (_, index) =>
        `${index}`.padEnd(MAX_LABEL_LENGTH, 'l'),
      ),
      deliverableKey: 'k'.repeat(64),
      blockedReason: 'r'.repeat(MAX_BLOCKED_REASON_LENGTH),
    });
    expect(fields.labels).toHaveLength(MAX_LABELS);
  });

  it.each([
    [{ title: ' \n ' }, 'title', 'title_empty'],
    [{ title: 't'.repeat(MAX_TASK_TITLE_LENGTH + 1) }, 'title', 'title_too_long'],
    [
      { description: 'd'.repeat(MAX_TASK_DESCRIPTION_LENGTH + 1) },
      'description',
      'description_too_long',
    ],
    [{ dueDate: '2026-02-30' }, 'dueDate', 'date_invalid'],
    [{ dueDate: 'tomorrow' }, 'dueDate', 'date_invalid'],
    [{ labels: ['ok', ' '] }, 'labels.1', 'label_empty'],
    [{ labels: ['l'.repeat(MAX_LABEL_LENGTH + 1)] }, 'labels.0', 'label_too_long'],
    [
      { labels: Array.from({ length: MAX_LABELS + 1 }, (_, index) => `label ${index}`) },
      'labels',
      'too_many_labels',
    ],
    [{ deliverableKey: '' }, 'deliverableKey', 'deliverable_unknown'],
    [{ deliverableKey: 'k'.repeat(65) }, 'deliverableKey', 'deliverable_unknown'],
    [{ blockedReason: ' \n ' }, 'blockedReason', 'blocked_reason_required'],
    [
      { blockedReason: 'r'.repeat(MAX_BLOCKED_REASON_LENGTH + 1) },
      'blockedReason',
      'blocked_reason_too_long',
    ],
  ])('refuses %j', (input, path, code) => {
    expect(problems(() => parseTaskFields(input))).toEqual([[path, code]]);
  });

  it('counts labels once each, after lowercasing', () => {
    const labels = Array.from({ length: MAX_LABELS }, (_, index) => `label ${index}`);
    expect(parseTaskFields({ labels: [...labels, 'LABEL 0'] }).labels).toEqual(labels);
  });

  it('lists every problem at once', () => {
    const error = thrown(() => parseTaskFields({ title: '', dueDate: 'soon' }));
    expect(error.message).toBe('Some task fields are not valid.');
    expect((error as Validation).fieldErrors.map(({ code }) => code)).toEqual([
      'title_empty',
      'date_invalid',
    ]);
  });
});

describe('assertManualMove', () => {
  it.each([
    ['todo', 'todo'],
    ['todo', 'in_progress'],
    ['todo', 'done'],
    ['in_progress', 'todo'],
    ['blocked', 'in_progress'],
    ['done', 'todo'],
    ['done', 'done'],
    // A task in review may be reordered within its column.
    ['in_review', 'in_review'],
  ] as const)('lets a person move a task from %s to %s', (from, to) => {
    expect(() => assertManualMove({ status: from, requiresReview: false }, to, null)).not.toThrow();
  });

  it('lets a task that needs review be reordered once done, or reopened', () => {
    for (const to of ['done', 'todo'] as const) {
      expect(() =>
        assertManualMove({ status: 'done', requiresReview: true }, to, null),
      ).not.toThrow();
    }
  });

  it('moves a task into blocked only with a reason', () => {
    expect(() =>
      assertManualMove({ status: 'in_progress', requiresReview: false }, 'blocked', 'Footage'),
    ).not.toThrow();
    expect(
      problems(() =>
        assertManualMove({ status: 'in_progress', requiresReview: false }, 'blocked', null),
      ),
    ).toEqual([['blockedReason', 'blocked_reason_required']]);
  });

  it.each([
    ['todo', false, 'in_review', 'submission_required'],
    ['blocked', false, 'in_review', 'submission_required'],
    ['in_review', false, 'todo', 'task_in_review'],
    ['in_review', false, 'done', 'task_in_review'],
    ['in_review', true, 'blocked', 'task_in_review'],
    ['todo', true, 'done', 'review_required'],
    ['in_progress', true, 'done', 'review_required'],
  ] as const)(
    'keeps review out of a person’s hands: %s (needs review: %s) to %s is %s',
    (from, requiresReview, to, code) => {
      const error = thrown(() => assertManualMove({ status: from, requiresReview }, to, 'Why'));
      expect(error).toBeInstanceOf(InvalidState);
      expect(error.code).toBe(code);
    },
  );
});

describe('blockedReasonFor', () => {
  it.each([
    ['blocked', ' Waiting on the venue ', 'Waiting on the venue'],
    ['blocked', ' \n ', null],
    ['blocked', null, null],
    ['blocked', undefined, null],
    // A reason given with a move anywhere else is not kept.
    ['todo', 'Waiting on the venue', null],
  ] as const)('into %s, takes %j as %j', (to, reason, expected) => {
    expect(blockedReasonFor(to as TaskStatus, reason)).toBe(expected);
  });

  it('refuses a reason that is too long', () => {
    expect(
      problems(() => blockedReasonFor('blocked', 'r'.repeat(MAX_BLOCKED_REASON_LENGTH + 1))),
    ).toEqual([['blockedReason', 'blocked_reason_too_long']]);
  });
});

describe('moved', () => {
  it('gives the task its new column and place, as a new version', () => {
    expect(moved(task(), { status: 'blocked', rank: 'r', blockedReason: 'Venue' }, LATER)).toEqual(
      task({
        status: 'blocked',
        rank: 'r',
        blockedReason: 'Venue',
        updatedAt: LATER,
        version: 2,
      }),
    );
  });

  it('drops the reason once the task leaves blocked', () => {
    const blocked = task({ status: 'blocked', blockedReason: 'Venue' });
    expect(
      moved(blocked, { status: 'todo', rank: 'i', blockedReason: 'Venue' }, LATER).blockedReason,
    ).toBeNull();
  });

  it('is done from when it moved into done, while it stays there', () => {
    const done = moved(task(), { status: 'done', rank: 'i', blockedReason: null }, AT);
    expect(done.doneAt).toEqual(AT);
    // Moving within the column keeps the time; leaving it clears it, and coming back restarts it.
    expect(moved(done, { status: 'done', rank: 'r', blockedReason: null }, LATER).doneAt).toEqual(
      AT,
    );
    const reopened = moved(done, { status: 'in_progress', rank: 'i', blockedReason: null }, LATER);
    expect(reopened.doneAt).toBeNull();
    const again = new Date('2026-03-03T09:00:00.000Z');
    expect(
      moved(reopened, { status: 'done', rank: 'i', blockedReason: null }, again).doneAt,
    ).toEqual(again);
  });
});

describe('changed', () => {
  it('changes only the fields that differ, and lists them in order', () => {
    const before = task({ labels: ['edit'], priority: 'high' });
    const result = changed(
      before,
      { priority: 'urgent', title: 'Cut the trailer', labels: ['edit', 'colour'], dueDate: null },
      LATER,
    );
    expect(result.fields).toEqual(['priority', 'labels']);
    expect(result.task).toEqual({
      ...before,
      priority: 'urgent',
      labels: ['edit', 'colour'],
      updatedAt: LATER,
      version: 2,
    });
  });

  it('leaves the task as it is when nothing changes', () => {
    const before = task({ labels: ['edit'] });
    expect(changed(before, { labels: ['edit'], requiresReview: false }, LATER)).toEqual({
      task: before,
      fields: [],
    });
  });

  it('changes the reason of a blocked task only', () => {
    const blocked = task({ status: 'blocked', blockedReason: 'Venue' });
    expect(changed(blocked, { blockedReason: 'Footage' }, LATER).task.blockedReason).toBe(
      'Footage',
    );
    const error = thrown(() => changed(task(), { blockedReason: 'Footage' }, LATER));
    expect(error).toBeInstanceOf(InvalidState);
    expect(error.code).toBe('task_not_blocked');
  });
});
