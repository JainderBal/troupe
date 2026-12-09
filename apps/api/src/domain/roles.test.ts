import { describe, expect, it } from 'vitest';
import { DomainError, Validation } from './errors.js';
import { MAX_ABS_CENTS } from './money.js';
import {
  ALL_SHARES_BPS,
  applyRoleChanges,
  assertSharesFit,
  changedRole,
  MAX_ROLE_DESCRIPTION_LENGTH,
  MAX_ROLE_LOCATION_LENGTH,
  MAX_ROLE_QUESTION_LENGTH,
  MAX_ROLE_QUESTIONS,
  MAX_ROLE_SLOTS,
  MAX_ROLE_TITLE_LENGTH,
  needsAdults,
  type NewRoleInput,
  type Pay,
  type PayInput,
  parseNewRole,
  parseRoleChanges,
  type Role,
  sharesOffered,
  withStatus,
} from './roles.js';

const AT = new Date('2026-03-01T09:00:00.000Z');
const LATER = new Date('2026-03-02T09:00:00.000Z');
const CREDIT = { kind: 'credit' } as const;
const SHARE = { kind: 'share', bps: 500 } as const;
const FIXED = { kind: 'fixed', cents: 20_000, currency: 'usd' } as const;

function role(overrides: Partial<Role> = {}): Role {
  return {
    id: '00000000-0000-7000-8000-000000000001',
    projectId: '00000000-0000-7000-8000-0000000000aa',
    title: 'Editor',
    description: null,
    pay: CREDIT,
    slots: 1,
    adultsOnly: false,
    inPerson: false,
    location: null,
    questions: [],
    videoRequired: true,
    status: 'open',
    position: 'i',
    createdAt: AT,
    updatedAt: AT,
    version: 1,
    ...overrides,
  };
}

/** An open role offering a share, for adults only as a paid role is. */
function share(id: string, bps: number, overrides: Partial<Role> = {}): Role {
  return role({ id, pay: { kind: 'share', bps }, adultsOnly: true, ...overrides });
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

/** The field errors' paths and codes of a `role_invalid` error. */
function problems(work: () => unknown): [string, string | undefined][] {
  const error = thrown(work);
  expect(error).toBeInstanceOf(Validation);
  expect(error.code).toBe('role_invalid');
  return (error as Validation).fieldErrors.map(({ path, code }) => [path, code]);
}

describe('a new role', () => {
  it('takes one person, from anywhere, and asks for a video, unless the owner says otherwise', () => {
    expect(parseNewRole({ title: '  Second\n camera  ', pay: CREDIT })).toEqual({
      title: 'Second camera',
      description: null,
      pay: CREDIT,
      slots: 1,
      adultsOnly: false,
      inPerson: false,
      location: null,
      questions: [],
      videoRequired: true,
    });
  });

  it('keeps what the owner wrote, cleaned', () => {
    expect(
      parseNewRole({
        title: 'Illustrator',
        description: '  Draws the cover.\r\nAnd the merch.  ',
        pay: CREDIT,
        slots: MAX_ROLE_SLOTS,
        adultsOnly: true,
        location: '  Manchester\tor Leeds ',
        questions: ['  What do you draw? ', 'Who inspires\nyou?'],
        videoRequired: false,
      }),
    ).toEqual({
      title: 'Illustrator',
      description: 'Draws the cover.\nAnd the merch.',
      pay: CREDIT,
      slots: MAX_ROLE_SLOTS,
      adultsOnly: true,
      inPerson: false,
      location: 'Manchester or Leeds',
      questions: ['What do you draw?', 'Who inspires you?'],
      videoRequired: false,
    });
  });

  it('reports every broken rule at once', () => {
    expect(
      problems(() =>
        parseNewRole({
          title: ' ',
          description: 'd'.repeat(MAX_ROLE_DESCRIPTION_LENGTH + 1),
          pay: { kind: 'fixed', cents: 0, currency: 'jpy' },
          slots: 0,
          location: 'l'.repeat(MAX_ROLE_LOCATION_LENGTH + 1),
          questions: ['', 'q'.repeat(MAX_ROLE_QUESTION_LENGTH + 1), 'a', 'b', 'c', 'd'],
        }),
      ),
    ).toEqual([
      ['title', 'title_empty'],
      ['description', 'description_too_long'],
      ['pay.cents', 'amount_invalid'],
      ['pay.currency', 'unsupported_currency'],
      ['slots', 'slots_invalid'],
      ['location', 'location_too_long'],
      ['questions.0', 'question_empty'],
      ['questions.1', 'question_too_long'],
      ['questions', 'too_many_questions'],
    ]);
  });
});

describe('role limits', () => {
  it('counts characters as people do', () => {
    const title = '🎬'.repeat(MAX_ROLE_TITLE_LENGTH);
    expect(parseRoleChanges({ title })).toEqual({ title });
    expect(problems(() => parseRoleChanges({ title: `${title}a` }))).toEqual([
      ['title', 'title_too_long'],
    ]);
  });

  it.each([
    ['description', { description: 'd'.repeat(MAX_ROLE_DESCRIPTION_LENGTH) }],
    ['location', { location: 'l'.repeat(MAX_ROLE_LOCATION_LENGTH) }],
    ['questions', { questions: Array<string>(MAX_ROLE_QUESTIONS).fill('q'.repeat(300)) }],
    ['slots', { slots: MAX_ROLE_SLOTS }],
  ])('takes the most %s a role may have', (_field, changes) => {
    expect(parseRoleChanges(changes)).toEqual(changes);
  });

  it.each([0, -1, 1.5, MAX_ROLE_SLOTS + 1])('refuses %d slots', (slots) => {
    expect(problems(() => parseRoleChanges({ slots }))).toEqual([['slots', 'slots_invalid']]);
  });

  it('takes out a description or location left blank, and leaves alone what was not sent', () => {
    expect(parseRoleChanges({})).toEqual({});
    expect(parseRoleChanges({ description: ' \n ', location: null })).toEqual({
      description: null,
      location: null,
    });
  });
});

describe('what a role pays', () => {
  const taken: [PayInput, Pay][] = [
    [
      { kind: 'share', bps: 1 },
      { kind: 'share', bps: 1 },
    ],
    [
      { kind: 'share', bps: ALL_SHARES_BPS },
      { kind: 'share', bps: ALL_SHARES_BPS },
    ],
    [FIXED, FIXED],
    [
      { kind: 'fixed', cents: MAX_ABS_CENTS, currency: ' GBP ' },
      { kind: 'fixed', cents: MAX_ABS_CENTS, currency: 'gbp' },
    ],
    [CREDIT, CREDIT],
  ];

  it.each(taken)('takes %j', (input, pay) => {
    expect(parseRoleChanges({ pay: input })).toEqual({ pay });
  });

  const refused: [PayInput, string, string][] = [
    [{ kind: 'share', bps: 0 }, 'pay.bps', 'share_invalid'],
    [{ kind: 'share', bps: -100 }, 'pay.bps', 'share_invalid'],
    [{ kind: 'share', bps: 12.5 }, 'pay.bps', 'share_invalid'],
    [{ kind: 'share', bps: ALL_SHARES_BPS + 1 }, 'pay.bps', 'share_invalid'],
    [{ kind: 'fixed', cents: -5_000, currency: 'usd' }, 'pay.cents', 'amount_invalid'],
    [{ kind: 'fixed', cents: 0, currency: 'usd' }, 'pay.cents', 'amount_invalid'],
    [{ kind: 'fixed', cents: 10.5, currency: 'usd' }, 'pay.cents', 'amount_invalid'],
    [{ kind: 'fixed', cents: MAX_ABS_CENTS + 1, currency: 'usd' }, 'pay.cents', 'amount_invalid'],
    [{ kind: 'fixed', cents: 5_000, currency: 'jpy' }, 'pay.currency', 'unsupported_currency'],
  ];

  it.each(refused)('refuses %j', (pay, path, code) => {
    expect(problems(() => parseRoleChanges({ pay }))).toEqual([[path, code]]);
  });
});

describe('the 18+ rule', () => {
  const cases: [string, Omit<NewRoleInput, 'title'>, boolean][] = [
    ['a share', { pay: SHARE }, true],
    ['a fixed amount', { pay: FIXED }, true],
    ['credit, in person', { pay: CREDIT, inPerson: true, location: 'Leeds' }, true],
    ['credit, from anywhere', { pay: CREDIT }, false],
  ];

  it.each(cases)('makes a role paying %s adults-only: %s', (_what, input, adults) => {
    const details = parseNewRole({ title: 'Grip', ...input });
    expect(needsAdults(details)).toBe(adults);
    expect(details.adultsOnly).toBe(adults);
  });

  it('lets an owner make any role adults-only', () => {
    expect(parseNewRole({ title: 'Grip', pay: CREDIT, adultsOnly: true }).adultsOnly).toBe(true);
  });

  it('refuses to open a paid or in-person role to everyone', () => {
    for (const input of cases.slice(0, 3).map(([, given]) => given)) {
      expect(problems(() => parseNewRole({ title: 'Grip', ...input, adultsOnly: false }))).toEqual([
        ['adultsOnly', 'adults_only_required'],
      ]);
    }
  });

  it('needs a location for an in-person role', () => {
    for (const location of [undefined, null, '  ']) {
      expect(
        problems(() => parseNewRole({ title: 'Grip', pay: SHARE, inPerson: true, location })),
      ).toEqual([['location', 'location_required']]);
    }
    expect(
      problems(() =>
        parseNewRole({ title: 'Grip', pay: SHARE, inPerson: true, adultsOnly: false }),
      ),
    ).toEqual([
      ['location', 'location_required'],
      ['adultsOnly', 'adults_only_required'],
    ]);
  });
});

describe('changing a role', () => {
  it('makes a role adults-only once it pays or goes in person', () => {
    expect(applyRoleChanges(role(), parseRoleChanges({ pay: FIXED }))).toMatchObject({
      pay: FIXED,
      adultsOnly: true,
    });
    expect(
      applyRoleChanges(role(), parseRoleChanges({ inPerson: true, location: 'Leeds' })),
    ).toMatchObject({ inPerson: true, location: 'Leeds', adultsOnly: true });
  });

  it('keeps a role that stops paying adults-only until an owner turns that off', () => {
    const credit = applyRoleChanges(share('a', 500), parseRoleChanges({ pay: CREDIT }));
    expect(credit).toMatchObject({ pay: CREDIT, adultsOnly: true });
    expect(applyRoleChanges(credit, parseRoleChanges({ adultsOnly: false })).adultsOnly).toBe(
      false,
    );
  });

  it('refuses to open a paying role to everyone, or to leave an in-person role nowhere', () => {
    expect(problems(() => applyRoleChanges(share('a', 500), { adultsOnly: false }))).toEqual([
      ['adultsOnly', 'adults_only_required'],
    ]);
    expect(problems(() => applyRoleChanges(role(), { inPerson: true }))).toEqual([
      ['location', 'location_required'],
    ]);
    const leeds = role({ inPerson: true, location: 'Leeds', adultsOnly: true });
    expect(problems(() => applyRoleChanges(leeds, parseRoleChanges({ location: ' ' })))).toEqual([
      ['location', 'location_required'],
    ]);
  });

  it('lists the fields that now differ, adults-only too when it turns on by itself', () => {
    const runner = role();
    expect(changedRole(runner, parseRoleChanges({ title: 'Editor', pay: SHARE }), LATER)).toEqual({
      role: { ...runner, pay: SHARE, adultsOnly: true, updatedAt: LATER, version: 2 },
      fields: ['pay', 'adultsOnly'],
    });
  });

  it('leaves a role as it is, at its version, when nothing changes', () => {
    const editor = share('a', 500, { questions: ['Why us?'] });
    const changes = parseRoleChanges({
      title: ' Editor ',
      pay: { kind: 'share', bps: 500 },
      adultsOnly: true,
      questions: ['Why us?'],
    });
    const change = changedRole(editor, changes, LATER);
    expect(change.fields).toEqual([]);
    expect(change.role).toBe(editor);
  });

  it('tells pay apart by kind and amount, and questions by their order', () => {
    const grip = role({ pay: FIXED, adultsOnly: true, questions: ['a', 'b'] });
    const fields = (changes: Parameters<typeof parseRoleChanges>[0]) =>
      changedRole(grip, parseRoleChanges(changes), LATER).fields;
    expect(fields({ pay: { ...FIXED, currency: 'eur' } })).toEqual(['pay']);
    expect(fields({ pay: { ...FIXED, cents: 20_001 } })).toEqual(['pay']);
    expect(fields({ pay: { kind: 'share', bps: 200 } })).toEqual(['pay']);
    expect(fields({ questions: ['b', 'a'] })).toEqual(['questions']);
    expect(fields({ questions: ['a'] })).toEqual(['questions']);
  });
});

describe('share offers', () => {
  const [a, b, c, d] = ['a', 'b', 'c', 'd'];

  it('counts an open share role once a slot, and nothing for any other role', () => {
    expect(sharesOffered(share(a, 1_500, { slots: 3 }))).toBe(4_500);
    expect(sharesOffered(share(a, 1_500, { status: 'closed' }))).toBe(0);
    expect(sharesOffered(role())).toBe(0);
    expect(sharesOffered(role({ pay: FIXED, adultsOnly: true }))).toBe(0);
  });

  it('lets the open roles offer all of what the project makes, and no more', () => {
    const roles = [
      share(a, 5_000),
      share(b, 2_000, { slots: 2 }),
      share(c, 9_000, { status: 'closed' }),
    ];
    expect(() => assertSharesFit(roles, share(d, 1_000))).not.toThrow();
    expect(thrown(() => assertSharesFit(roles, share(d, 1_001)))).toMatchObject({
      code: 'role_invalid',
      fieldErrors: [
        {
          path: 'pay.bps',
          code: 'shares_over_total',
          message:
            'The other open roles offer 90% of what the project makes, so this one can offer at ' +
            'most 10% across its slots.',
        },
      ],
    });
  });

  it('counts a role being changed as it will be, not twice', () => {
    const roles = [share(a, 6_000), share(b, 4_000)];
    expect(() => assertSharesFit(roles, share(b, 2_000, { slots: 2 }))).not.toThrow();
    expect(problems(() => assertSharesFit(roles, share(b, 2_001, { slots: 2 })))).toEqual([
      ['pay.bps', 'shares_over_total'],
    ]);
  });

  it('lets a closed role offer anything until it opens again', () => {
    const roles = [share(a, ALL_SHARES_BPS)];
    expect(() => assertSharesFit(roles, share(b, 5_000, { status: 'closed' }))).not.toThrow();
    expect(problems(() => assertSharesFit(roles, share(b, 5_000)))).toEqual([
      ['pay.bps', 'shares_over_total'],
    ]);
  });
});

describe('closing and reopening', () => {
  it('changes the status one version at a time, and nothing when it is already so', () => {
    const open = role();
    const closed = withStatus(open, 'closed', LATER);
    expect(closed).toEqual({ ...open, status: 'closed', updatedAt: LATER, version: 2 });
    expect(withStatus(closed, 'closed', AT)).toBe(closed);
    expect(withStatus(closed, 'open', AT)).toEqual({ ...open, updatedAt: AT, version: 3 });
  });
});
