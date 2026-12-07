import { describe, expect, it } from 'vitest';
import { InvalidState, Validation } from './errors.js';
import {
  assertOpen,
  awaitingAcceptance,
  coversMembers,
  diffTerms,
  isIsoDate,
  MAX_DELIVERABLES,
  parseTerms,
  PROPOSAL_STATUSES,
  type Terms,
  type TermsInput,
  type TermsProposal,
  type TermsRules,
} from './terms.js';

const ADA = '00000000-0000-7000-8000-00000000000a';
const GRACE = '00000000-0000-7000-8000-00000000000b';
const LINUS = '00000000-0000-7000-8000-00000000000c';

function rules(overrides: Partial<TermsRules> = {}): TermsRules {
  let keys = 0;
  return {
    memberIds: [ADA, GRACE],
    knownKeys: new Set(['film']),
    newKey: () => {
      keys += 1;
      return `new-${keys}`;
    },
    ...overrides,
  };
}

function input(overrides: Partial<TermsInput> = {}): TermsInput {
  return {
    startDate: '2026-04-01',
    endDate: '2026-04-30',
    notes: 'Two videos, one launch.',
    deliverables: [{ key: 'film', userId: GRACE, description: 'Edit the launch film' }],
    split: [
      { userId: ADA, bps: 6_000 },
      { userId: GRACE, bps: 4_000 },
    ],
    ...overrides,
  };
}

/** The field errors' paths and codes, or a failure if it did not throw. */
function problems(work: () => unknown): [string, string | undefined][] {
  try {
    work();
  } catch (error) {
    expect(error).toBeInstanceOf(Validation);
    expect((error as Validation).code).toBe('terms_invalid');
    return (error as Validation).fieldErrors.map(({ path, code }) => [path, code]);
  }
  throw new Error('expected it to throw');
}

describe('parseTerms', () => {
  it('cleans the text, keys new deliverables and keeps known ones, and defaults quantities', () => {
    const terms = parseTerms(
      input({
        notes: '  Two videos,\n\none launch.  ',
        deliverables: [
          { key: 'film', userId: GRACE, description: ' Edit the film ', dueDate: '2026-04-20' },
          { userId: ADA, description: 'Posts', quantity: 3 },
        ],
      }),
      rules(),
    );

    expect(terms).toEqual({
      startDate: '2026-04-01',
      endDate: '2026-04-30',
      notes: 'Two videos,\n\none launch.',
      deliverables: [
        {
          key: 'film',
          userId: GRACE,
          description: 'Edit the film',
          quantity: 1,
          dueDate: '2026-04-20',
        },
        { key: 'new-1', userId: ADA, description: 'Posts', quantity: 3, dueDate: null },
      ],
      split: [
        { userId: ADA, bps: 6_000 },
        { userId: GRACE, bps: 4_000 },
      ],
    });
  });

  it('takes terms without dates, notes or deliverables, and blank notes as none', () => {
    expect(
      parseTerms(
        input({ startDate: null, endDate: undefined, notes: '  ', deliverables: [] }),
        rules(),
      ),
    ).toMatchObject({ startDate: null, endDate: null, notes: null, deliverables: [] });
  });

  it('refuses a split that does not add up to 10,000 or misses a member', () => {
    expect(
      problems(() =>
        parseTerms(
          input({
            split: [
              { userId: ADA, bps: 6_000 },
              { userId: GRACE, bps: 3_000 },
            ],
          }),
          rules(),
        ),
      ),
    ).toEqual([['split', 'split_total']]);
    expect(
      problems(() => parseTerms(input({ split: [{ userId: ADA, bps: 10_000 }] }), rules())),
    ).toEqual([['split', 'member_missing']]);
  });

  it('refuses shares for non-members, twice for one member, or outside 0 to 10,000', () => {
    expect(
      problems(() =>
        parseTerms(
          input({
            split: [
              { userId: ADA, bps: 5_000 },
              { userId: LINUS, bps: 5_000 },
              { userId: GRACE, bps: 0 },
            ],
          }),
          rules(),
        ),
      ),
    ).toEqual([['split.1.userId', 'not_a_member']]);
    expect(
      problems(() =>
        parseTerms(
          input({
            split: [
              { userId: ADA, bps: 5_000 },
              { userId: ADA, bps: 5_000 },
            ],
          }),
          rules(),
        ),
      ),
    ).toEqual([
      ['split.1.userId', 'share_repeated'],
      ['split', 'member_missing'],
    ]);
    expect(
      problems(() =>
        parseTerms(
          input({
            split: [
              { userId: ADA, bps: 10_001 },
              { userId: GRACE, bps: -1 },
            ],
          }),
          rules(),
        ),
      ),
    ).toEqual([
      ['split.0.bps', 'bps_invalid'],
      ['split.1.bps', 'bps_invalid'],
    ]);
    expect(
      problems(() => parseTerms(input({ split: [], deliverables: [] }), rules({ memberIds: [] }))),
    ).toEqual([['split', 'split_empty']]);
  });

  it('allows a share of 0 basis points', () => {
    const terms = parseTerms(
      input({
        split: [
          { userId: ADA, bps: 10_000 },
          { userId: GRACE, bps: 0 },
        ],
      }),
      rules(),
    );
    expect(terms.split).toEqual([
      { userId: ADA, bps: 10_000 },
      { userId: GRACE, bps: 0 },
    ]);
  });

  it('refuses deliverables that are not right, each with its own code', () => {
    expect(
      problems(() =>
        parseTerms(
          input({
            deliverables: [
              { key: 'unknown', userId: GRACE, description: 'A' },
              { key: 'film', userId: LINUS, description: '   ' },
              { key: 'film', userId: GRACE, description: 'x'.repeat(501), quantity: 0 },
              { userId: ADA, description: 'B', quantity: 2.5, dueDate: '2026-02-30' },
            ],
          }),
          rules(),
        ),
      ),
    ).toEqual([
      ['deliverables.0.key', 'deliverable_unknown'],
      ['deliverables.1.userId', 'not_a_member'],
      ['deliverables.1.description', 'description_empty'],
      ['deliverables.2.key', 'deliverable_repeated'],
      ['deliverables.2.description', 'description_too_long'],
      ['deliverables.2.quantity', 'quantity_invalid'],
      ['deliverables.3.quantity', 'quantity_invalid'],
      ['deliverables.3.dueDate', 'date_invalid'],
    ]);
    const many = Array.from({ length: MAX_DELIVERABLES + 1 }, () => ({
      userId: ADA,
      description: 'Post',
    }));
    expect(problems(() => parseTerms(input({ deliverables: many }), rules()))).toEqual([
      ['deliverables', 'too_many_deliverables'],
    ]);
  });

  it('refuses dates that are not dates, an end before the start, and long notes', () => {
    expect(
      problems(() =>
        parseTerms(
          input({ startDate: '2026-04-31', endDate: 'soon', notes: 'n'.repeat(5_001) }),
          rules(),
        ),
      ),
    ).toEqual([
      ['startDate', 'date_invalid'],
      ['endDate', 'date_invalid'],
      ['notes', 'notes_too_long'],
    ]);
    expect(
      problems(() =>
        parseTerms(input({ startDate: '2026-05-01', endDate: '2026-04-30' }), rules()),
      ),
    ).toEqual([['endDate', 'end_before_start']]);
  });
});

describe('isIsoDate', () => {
  it.each([
    ['2026-04-30', true],
    ['2028-02-29', true],
    ['2026-02-29', false],
    ['2026-13-01', false],
    ['2026-4-30', false],
    ['2026-04-30T00:00:00Z', false],
  ])('%s → %s', (value, valid) => {
    expect(isIsoDate(value)).toBe(valid);
  });
});

function proposal(overrides: Partial<TermsProposal> = {}): TermsProposal {
  return {
    id: 'p1',
    projectId: 'project',
    version: 1,
    parentVersion: null,
    proposedBy: ADA,
    status: 'open',
    ...parseTerms(input(), rules()),
    acceptances: [{ userId: ADA, acceptedAt: new Date('2026-03-01T09:00:00.000Z') }],
    createdAt: new Date('2026-03-01T09:00:00.000Z'),
    closedAt: null,
    ...overrides,
  };
}

describe('acceptance', () => {
  it('waits for every member in the split who has not accepted', () => {
    expect(awaitingAcceptance(proposal())).toEqual([GRACE]);
    expect(
      awaitingAcceptance(
        proposal({
          acceptances: [
            { userId: GRACE, acceptedAt: new Date() },
            { userId: ADA, acceptedAt: new Date() },
          ],
        }),
      ),
    ).toEqual([]);
  });

  it('knows when the members are no longer the ones the split covers', () => {
    expect(coversMembers(proposal(), [GRACE, ADA])).toBe(true);
    expect(coversMembers(proposal(), [ADA, GRACE, LINUS])).toBe(false);
    expect(coversMembers(proposal(), [ADA])).toBe(false);
  });

  it('answers only an open proposal, naming where a closed one stands', () => {
    expect(() => {
      assertOpen(proposal());
    }).not.toThrow();
    for (const status of PROPOSAL_STATUSES.filter((each) => each !== 'open')) {
      let caught: unknown;
      try {
        assertOpen(proposal({ status, version: 2 }));
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(InvalidState);
      expect(caught).toMatchObject({
        code: `proposal_${status}`,
        details: { status, version: 2 },
      });
    }
  });
});

describe('diffTerms', () => {
  const from: Terms = {
    startDate: '2026-04-01',
    endDate: '2026-04-30',
    notes: 'First draft.',
    deliverables: [
      {
        key: 'film',
        userId: GRACE,
        description: 'Edit the film',
        quantity: 1,
        dueDate: '2026-04-20',
      },
      { key: 'posts', userId: ADA, description: 'Posts', quantity: 3, dueDate: null },
      { key: 'thumb', userId: GRACE, description: 'Thumbnail', quantity: 1, dueDate: null },
    ],
    split: [
      { userId: ADA, bps: 6_000 },
      { userId: GRACE, bps: 4_000 },
    ],
  };

  it('lists changed dates, deliverables and split lines, and leaves out what stayed', () => {
    const to: Terms = {
      ...from,
      endDate: '2026-05-15',
      deliverables: [
        {
          key: 'film',
          userId: GRACE,
          description: 'Edit the film',
          quantity: 2,
          dueDate: '2026-05-01',
        },
        { key: 'thumb', userId: GRACE, description: 'Thumbnail', quantity: 1, dueDate: null },
        { key: 'reel', userId: LINUS, description: 'A reel', quantity: 1, dueDate: null },
      ],
      split: [
        { userId: LINUS, bps: 1_000 },
        { userId: ADA, bps: 5_000 },
        { userId: GRACE, bps: 4_000 },
      ],
    };

    expect(diffTerms(from, to)).toEqual({
      startDate: null,
      endDate: { from: '2026-04-30', to: '2026-05-15' },
      notes: null,
      deliverables: [
        {
          key: 'film',
          change: 'changed',
          from: from.deliverables[0],
          to: to.deliverables[0],
          fields: ['quantity', 'dueDate'],
        },
        { key: 'reel', change: 'added', from: null, to: to.deliverables[2], fields: [] },
        { key: 'posts', change: 'removed', from: from.deliverables[1], to: null, fields: [] },
      ],
      split: [
        { userId: LINUS, from: 0, to: 1_000 },
        { userId: ADA, from: 6_000, to: 5_000 },
      ],
    });
  });

  it('shows a member who left the split going to 0, and finds nothing between equal terms', () => {
    const fewer: Terms = { ...from, notes: null, split: [{ userId: ADA, bps: 10_000 }] };
    expect(diffTerms(from, fewer)).toMatchObject({
      notes: { from: 'First draft.', to: null },
      split: [
        { userId: ADA, from: 6_000, to: 10_000 },
        { userId: GRACE, from: 4_000, to: 0 },
      ],
    });
    expect(diffTerms(from, from)).toEqual({
      startDate: null,
      endDate: null,
      notes: null,
      deliverables: [],
      split: [],
    });
  });
});
