import { describe, expect, it } from 'vitest';
import { DomainError, InvalidState, Validation } from './errors.js';
import {
  assertOpsTask,
  assertRoomForItem,
  changedItem,
  type ChecklistItem,
  MAX_BUDGET_NOTE_LENGTH,
  MAX_CHECKLIST_ITEMS,
  MAX_CHECKLIST_TEXT_LENGTH,
  MAX_VENDOR_NAME_LENGTH,
  MAX_VENDOR_PHONE_LENGTH,
  movedItem,
  NO_OPS_FIELDS,
  type OpsFields,
  type OpsInput,
  opsChanges,
  parseChecklistItemFields,
  parseOpsFields,
  type VendorInput,
} from './ops.js';

const AT = new Date('2026-03-01T09:00:00.000Z');
const LATER = new Date('2026-03-02T09:00:00.000Z');
const ADA = '00000000-0000-7000-8000-000000000002';
const GRACE = '00000000-0000-7000-8000-000000000003';

function item(overrides: Partial<ChecklistItem> = {}): ChecklistItem {
  return {
    id: '00000000-0000-7000-8000-000000000010',
    projectId: '00000000-0000-7000-8000-0000000000aa',
    taskId: '00000000-0000-7000-8000-000000000001',
    text: 'Call three venues',
    done: false,
    doneBy: null,
    doneAt: null,
    assigneeId: null,
    rank: 'i',
    createdBy: ADA,
    createdAt: AT,
    updatedAt: AT,
    version: 1,
    ...overrides,
  };
}

function input(overrides: Partial<OpsInput> = {}): OpsInput {
  return { category: 'venue', vendor: null, budgetNote: null, ...overrides };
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

/** The field errors' paths and codes of a validation error with this code. */
function problems(code: string, work: () => unknown): [string, string | undefined][] {
  const error = thrown(work);
  expect(error).toBeInstanceOf(Validation);
  expect(error.code).toBe(code);
  return (error as Validation).fieldErrors.map(({ path, code }) => [path, code]);
}

describe('parseOpsFields', () => {
  it('cleans each detail: one-line name and phone, lowercase email, https link, kept lines', () => {
    expect(
      parseOpsFields({
        category: 'venue',
        vendor: {
          name: '  The\nOld   Mill ',
          email: ' Bookings@OldMill.example ',
          phone: ' +44 20 7946 0958 ',
          url: 'https://OldMill.example/book',
        },
        budgetNote: ' Up to £800.\r\nSplit through shared costs. ',
      }),
    ).toEqual({
      category: 'venue',
      vendor: {
        name: 'The Old Mill',
        email: 'bookings@oldmill.example',
        phone: '+44 20 7946 0958',
        url: 'https://oldmill.example/book',
      },
      budgetNote: 'Up to £800.\nSplit through shared costs.',
    });
  });

  it('takes a blank detail as none, and a vendor with no details as no vendor', () => {
    expect(
      parseOpsFields(input({ vendor: { name: 'Gear Co', email: '  ', phone: null } })),
    ).toEqual({
      category: 'venue',
      vendor: { name: 'Gear Co', email: null, phone: null, url: null },
      budgetNote: null,
    });
    expect(
      parseOpsFields({
        category: null,
        vendor: { name: ' ', email: '', phone: '\n', url: ' ' },
        budgetNote: ' \n ',
      }),
    ).toEqual(NO_OPS_FIELDS);
    expect(parseOpsFields(input({ vendor: {} }))).toEqual({ ...NO_OPS_FIELDS, category: 'venue' });
  });

  it.each<[string, VendorInput | null, string | null, [string, string][]]>([
    [
      'a long name',
      { name: 'n'.repeat(MAX_VENDOR_NAME_LENGTH + 1) },
      null,
      [['vendor.name', 'vendor_name_too_long']],
    ],
    [
      'an email that is not one',
      { email: 'bookings at mill' },
      null,
      [['vendor.email', 'email_invalid']],
    ],
    [
      'a long phone number',
      { phone: '1'.repeat(MAX_VENDOR_PHONE_LENGTH + 1) },
      null,
      [['vendor.phone', 'phone_too_long']],
    ],
    [
      'a phone number in words',
      { phone: 'call the front desk' },
      null,
      [['vendor.phone', 'phone_invalid']],
    ],
    [
      'a phone number too short to dial',
      { phone: '12-34' },
      null,
      [['vendor.phone', 'phone_invalid']],
    ],
    ['a plain http link', { url: 'http://mill.example' }, null, [['vendor.url', 'url_not_https']]],
    ['a script link', { url: 'javascript:alert(1)' }, null, [['vendor.url', 'url_not_https']]],
    [
      'a link without a site name',
      { url: 'https://192.168.0.1/book' },
      null,
      [['vendor.url', 'url_invalid']],
    ],
    ['half a link', { url: 'mill.example/book' }, null, [['vendor.url', 'url_invalid']]],
    [
      'a long budget note',
      null,
      'b'.repeat(MAX_BUDGET_NOTE_LENGTH + 1),
      [['budgetNote', 'budget_note_too_long']],
    ],
  ])('refuses %s', (_name, vendor, budgetNote, expected) => {
    expect(problems('ops_invalid', () => parseOpsFields(input({ vendor, budgetNote })))).toEqual(
      expected,
    );
  });

  it('reports every problem at once', () => {
    const error = thrown(() =>
      parseOpsFields(
        input({
          vendor: { email: 'nope', phone: 'nope', url: 'nope' },
          budgetNote: 'b'.repeat(MAX_BUDGET_NOTE_LENGTH + 1),
        }),
      ),
    );
    expect(error.message).toBe('Some ops details are not valid.');
    expect((error as Validation).fieldErrors.map(({ path }) => path)).toEqual([
      'vendor.email',
      'vendor.phone',
      'vendor.url',
      'budgetNote',
    ]);
  });

  it.each([
    '+44 20 7946 0958',
    '(555) 010-4477',
    '555.010.4477 ext. 89',
    '555-0104 x12',
    '+1 555 0104 ext 3',
  ])('takes the phone number %s', (phone) => {
    expect(parseOpsFields(input({ vendor: { phone } })).vendor?.phone).toBe(phone);
  });

  it('keeps names and notes at their longest', () => {
    const name = 'n'.repeat(MAX_VENDOR_NAME_LENGTH);
    const note = 'b'.repeat(MAX_BUDGET_NOTE_LENGTH);
    expect(parseOpsFields(input({ vendor: { name }, budgetNote: note }))).toMatchObject({
      vendor: { name },
      budgetNote: note,
    });
  });
});

describe('opsChanges', () => {
  const set: OpsFields = {
    category: 'venue',
    vendor: { name: 'The Old Mill', email: null, phone: null, url: null },
    budgetNote: 'Up to £800.',
  };

  it('finds nothing to change in details nobody set, or in the same details again', () => {
    expect(opsChanges(null, NO_OPS_FIELDS)).toEqual([]);
    expect(opsChanges(set, { ...set, vendor: { ...set.vendor! } })).toEqual([]);
  });

  it('lists the parts that change, in a fixed order', () => {
    expect(opsChanges(null, set)).toEqual(['category', 'vendor', 'budgetNote']);
    expect(opsChanges(set, { ...set, budgetNote: null, category: 'other' })).toEqual([
      'category',
      'budgetNote',
    ]);
    expect(opsChanges(set, { ...set, vendor: null })).toEqual(['vendor']);
    expect(opsChanges({ ...set, vendor: null }, set)).toEqual(['vendor']);
    for (const detail of ['name', 'email', 'phone', 'url'] as const) {
      const vendor = { ...set.vendor!, [detail]: `${detail} changed` };
      expect(opsChanges(set, { ...set, vendor })).toEqual(['vendor']);
    }
  });
});

describe('assertOpsTask', () => {
  it('lets ops tasks through, and refuses work tasks with a 409', () => {
    expect(() => {
      assertOpsTask({ kind: 'ops' });
    }).not.toThrow();
    const error = thrown(() => {
      assertOpsTask({ kind: 'work' });
    });
    expect(error).toBeInstanceOf(InvalidState);
    expect(error.code).toBe('task_not_ops');
  });
});

describe('parseChecklistItemFields', () => {
  it('cleans the text onto one line, and keeps only the fields given', () => {
    expect(parseChecklistItemFields({ text: '  Sign\nthe contract ' })).toEqual({
      text: 'Sign the contract',
    });
    expect(parseChecklistItemFields({ done: true, assigneeId: null })).toEqual({
      done: true,
      assigneeId: null,
    });
    expect(parseChecklistItemFields({ assigneeId: GRACE })).toEqual({ assigneeId: GRACE });
    expect(parseChecklistItemFields({})).toEqual({});
    const longest = 't'.repeat(MAX_CHECKLIST_TEXT_LENGTH);
    expect(parseChecklistItemFields({ text: longest })).toEqual({ text: longest });
  });

  it.each([
    [' \n ', 'text_empty'],
    ['t'.repeat(MAX_CHECKLIST_TEXT_LENGTH + 1), 'text_too_long'],
  ])('refuses the text %j', (text, code) => {
    expect(problems('checklist_item_invalid', () => parseChecklistItemFields({ text }))).toEqual([
      ['text', code],
    ]);
  });
});

describe('assertRoomForItem', () => {
  it(`allows ${MAX_CHECKLIST_ITEMS} items and no more`, () => {
    expect(() => {
      assertRoomForItem(MAX_CHECKLIST_ITEMS - 1);
    }).not.toThrow();
    const error = thrown(() => {
      assertRoomForItem(MAX_CHECKLIST_ITEMS);
    });
    expect(error).toBeInstanceOf(InvalidState);
    expect(error.code).toBe('checklist_full');
  });
});

describe('changedItem', () => {
  it('changes nothing when every field is as it is', () => {
    const current = item({ assigneeId: GRACE });
    expect(changedItem(current, {}, ADA, LATER)).toEqual({ item: current, fields: [] });
    expect(
      changedItem(current, { text: current.text, done: false, assigneeId: GRACE }, ADA, LATER),
    ).toEqual({ item: current, fields: [] });
  });

  it('records who checked an item off and when, and clears both when it is unchecked', () => {
    const checked = changedItem(item(), { done: true }, GRACE, LATER);
    expect(checked).toEqual({
      item: item({ done: true, doneBy: GRACE, doneAt: LATER, updatedAt: LATER, version: 2 }),
      fields: ['done'],
    });
    const later = new Date('2026-03-03T09:00:00.000Z');
    expect(changedItem(checked.item, { done: false }, ADA, later)).toEqual({
      item: item({ updatedAt: later, version: 3 }),
      fields: ['done'],
    });
  });

  it('changes the text and assignee, listing the fields in a fixed order', () => {
    const done = item({ done: true, doneBy: ADA, doneAt: AT });
    expect(changedItem(done, { assigneeId: GRACE, text: 'Call two venues' }, GRACE, LATER)).toEqual(
      {
        item: { ...done, text: 'Call two venues', assigneeId: GRACE, updatedAt: LATER, version: 2 },
        fields: ['text', 'assigneeId'],
      },
    );
  });
});

describe('movedItem', () => {
  it('puts an item in a new place as a new version', () => {
    expect(movedItem(item(), 'c', LATER)).toEqual(
      item({ rank: 'c', updatedAt: LATER, version: 2 }),
    );
  });
});
