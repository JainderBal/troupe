import { describe, expect, it } from 'vitest';
import { InvalidState, Validation } from './errors.js';
import { MAX_ABS_CENTS } from './money.js';
import type { Pay as RolePay } from './roles.js';
import {
  assertOpen,
  awaitingAcceptance,
  coversMembers,
  DEFAULT_SOURCE_KEY,
  defaultSource,
  diffTerms,
  isIsoDate,
  lockBreaks,
  MAX_DELIVERABLES,
  MAX_SOURCES,
  parseTerms,
  PROPOSAL_STATUSES,
  type SalesLock,
  salesLockBreaks,
  type SourceInput,
  type SplitLineInput,
  startingTerms,
  type Terms,
  type TermsInput,
  type TermsProposal,
  type TermsRules,
} from './terms.js';

const ADA = '00000000-0000-7000-8000-00000000000a';
const GRACE = '00000000-0000-7000-8000-00000000000b';
const LINUS = '00000000-0000-7000-8000-00000000000c';
const MAYA = '00000000-0000-7000-8000-00000000000d';

function rules(overrides: Partial<TermsRules> = {}): TermsRules {
  let keys = 0;
  return {
    memberIds: [ADA, GRACE],
    knownKeys: new Set(['film']),
    knownSourceKeys: new Set(['backing']),
    newKey: () => {
      keys += 1;
      return `new-${keys}`;
    },
    defaultConceptOwnerId: ADA,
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

const splitProblems = (split: readonly SplitLineInput[]) =>
  problems(() => parseTerms(input({ split }), rules()));

const sourceProblems = (sources: readonly SourceInput[]) =>
  problems(() => parseTerms(input({ sources }), rules()));

describe('parseTerms', () => {
  it('cleans the text, keys new deliverables and keeps known ones, and fills in defaults', () => {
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
      releaseDate: null,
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
        { userId: ADA, kind: 'share', bps: 6_000 },
        { userId: GRACE, kind: 'share', bps: 4_000 },
      ],
      currency: 'usd',
      sources: [
        {
          key: DEFAULT_SOURCE_KEY,
          label: "Each member's own channels",
          kind: 'kept',
          receiverId: null,
        },
      ],
      costsRepaidFirst: true,
      conceptOwnerId: ADA,
      leaverRule: 'keep_approved',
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

  it('pays each member a share, a fixed amount or a credit; a line with no kind is a share', () => {
    const terms = parseTerms(
      input({
        deliverables: [],
        split: [
          { userId: ADA, bps: 10_000 },
          { userId: GRACE, kind: 'fixed', cents: 50_000 },
          { userId: LINUS, kind: 'credit' },
          { userId: MAYA, kind: 'share', bps: 0 },
        ],
      }),
      rules({ memberIds: [ADA, GRACE, LINUS, MAYA] }),
    );

    expect(terms.split).toEqual([
      { userId: ADA, kind: 'share', bps: 10_000 },
      { userId: GRACE, kind: 'fixed', cents: 50_000 },
      { userId: LINUS, kind: 'credit' },
      { userId: MAYA, kind: 'share', bps: 0 },
    ]);
  });

  it('refuses shares that do not add up to 10,000, terms with no share, or a missing member', () => {
    expect(
      splitProblems([
        { userId: ADA, bps: 6_000 },
        { userId: GRACE, bps: 3_000 },
      ]),
    ).toEqual([['split', 'split_total']]);
    // Shares add up among the members paid one, whatever the others are paid.
    expect(
      splitProblems([
        { userId: ADA, bps: 6_000 },
        { userId: GRACE, kind: 'fixed', cents: 10_000 },
      ]),
    ).toEqual([['split', 'split_total']]);
    expect(
      splitProblems([
        { userId: ADA, kind: 'fixed', cents: 10_000 },
        { userId: GRACE, kind: 'credit' },
      ]),
    ).toEqual([['split', 'share_missing']]);
    expect(splitProblems([{ userId: ADA, bps: 10_000 }])).toEqual([['split', 'member_missing']]);
    expect(splitProblems([])).toEqual([
      ['split', 'share_missing'],
      ['split', 'member_missing'],
      ['split', 'member_missing'],
    ]);
  });

  it('refuses lines for non-members, two lines for one member, or shares out of range', () => {
    expect(
      splitProblems([
        { userId: ADA, bps: 5_000 },
        { userId: LINUS, bps: 5_000 },
        { userId: GRACE, bps: 0 },
      ]),
    ).toEqual([['split.1.userId', 'not_a_member']]);
    expect(
      splitProblems([
        { userId: ADA, bps: 5_000 },
        { userId: ADA, bps: 5_000 },
      ]),
    ).toEqual([
      ['split.1.userId', 'member_repeated'],
      ['split', 'member_missing'],
    ]);
    expect(
      splitProblems([
        { userId: ADA, bps: 10_001 },
        { userId: GRACE, bps: -1 },
      ]),
    ).toEqual([
      ['split.0.bps', 'bps_invalid'],
      ['split.1.bps', 'bps_invalid'],
    ]);
  });

  const fixedLine = (cents: number) =>
    parseTerms(
      input({
        split: [
          { userId: ADA, bps: 10_000 },
          { userId: GRACE, kind: 'fixed', cents },
        ],
      }),
      rules(),
    );

  it.each([100, 12_345, MAX_ABS_CENTS])('pays a fixed amount of %s cents', (cents) => {
    expect(fixedLine(cents).split[1]).toEqual({ userId: GRACE, kind: 'fixed', cents });
  });

  it.each([0, 99, 150.5, MAX_ABS_CENTS + 1])('refuses a fixed amount of %s cents', (cents) => {
    expect(problems(() => fixedLine(cents))).toEqual([['split.1.cents', 'amount_invalid']]);
  });

  it('takes a supported currency in any case, and refuses others', () => {
    expect(parseTerms(input({ currency: ' EUR ' }), rules()).currency).toBe('eur');
    expect(problems(() => parseTerms(input({ currency: 'jpy' }), rules()))).toEqual([
      ['currency', 'unsupported_currency'],
    ]);
  });

  it('takes a release date, but not one before the start', () => {
    expect(parseTerms(input({ releaseDate: '2026-05-01' }), rules()).releaseDate).toBe(
      '2026-05-01',
    );
    expect(
      parseTerms(input({ startDate: null, releaseDate: '2026-01-01' }), rules()).releaseDate,
    ).toBe('2026-01-01');
    expect(problems(() => parseTerms(input({ releaseDate: '2026-03-31' }), rules()))).toEqual([
      ['releaseDate', 'release_before_start'],
    ]);
    expect(problems(() => parseTerms(input({ releaseDate: 'launch day' }), rules()))).toEqual([
      ['releaseDate', 'date_invalid'],
    ]);
  });

  it('keeps known sources, keys new ones, and names whom a settled-up source lands with', () => {
    const terms = parseTerms(
      input({
        sources: [
          { key: 'backing', label: '  Pre-orders\n and backing ', kind: 'through_troupe' },
          { key: DEFAULT_SOURCE_KEY, label: 'Our own channels', kind: 'kept', receiverId: null },
          { label: 'The shared upload', kind: 'settled_up', receiverId: GRACE },
        ],
      }),
      rules(),
    );

    expect(terms.sources).toEqual([
      { key: 'backing', label: 'Pre-orders and backing', kind: 'through_troupe', receiverId: null },
      { key: DEFAULT_SOURCE_KEY, label: 'Our own channels', kind: 'kept', receiverId: null },
      { key: 'new-1', label: 'The shared upload', kind: 'settled_up', receiverId: GRACE },
    ]);
    // Terms may list no source; leaving the sources out lists the default one.
    expect(parseTerms(input({ sources: [] }), rules()).sources).toEqual([]);
    expect(parseTerms(input(), rules()).sources).toEqual([defaultSource()]);
  });

  it.each<[string, SourceInput, string, string]>([
    ['an unknown key', { key: 'tickets', label: 'Tickets', kind: 'kept' }, 'key', 'source_unknown'],
    ['an empty label', { label: ' \n ', kind: 'kept' }, 'label', 'label_empty'],
    ['a label too long', { label: 'x'.repeat(121), kind: 'kept' }, 'label', 'label_too_long'],
    [
      'a settled-up source with no receiver',
      { label: 'The shared upload', kind: 'settled_up' },
      'receiverId',
      'receiver_missing',
    ],
    [
      'a receiver who is not a member',
      { label: 'The shared upload', kind: 'settled_up', receiverId: LINUS },
      'receiverId',
      'not_a_member',
    ],
    [
      'a receiver for a source that is not settled up',
      { label: 'Ads', kind: 'kept', receiverId: ADA },
      'receiverId',
      'receiver_not_allowed',
    ],
  ])('refuses %s', (_name, source, field, code) => {
    expect(sourceProblems([source])).toEqual([[`sources.0.${field}`, code]]);
  });

  it('refuses a source listed twice, and more sources than terms list', () => {
    expect(
      sourceProblems([
        { key: 'backing', label: 'Backing', kind: 'through_troupe' },
        { key: 'backing', label: 'Sales', kind: 'through_troupe' },
      ]),
    ).toEqual([['sources.1.key', 'source_repeated']]);
    const many = Array.from({ length: MAX_SOURCES + 1 }, () => ({
      label: 'Ads',
      kind: 'kept' as const,
    }));
    expect(sourceProblems(many)).toEqual([['sources', 'too_many_sources']]);
  });

  it('keeps the concept owner, a member, and the money flags as given', () => {
    expect(
      parseTerms(
        input({ conceptOwnerId: GRACE, costsRepaidFirst: false, leaverRule: 'forfeit' }),
        rules(),
      ),
    ).toMatchObject({ conceptOwnerId: GRACE, costsRepaidFirst: false, leaverRule: 'forfeit' });
    expect(problems(() => parseTerms(input({ conceptOwnerId: LINUS }), rules()))).toEqual([
      ['conceptOwnerId', 'not_a_member'],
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

describe('the lock a launched campaign puts on the terms', () => {
  const lock = { currency: 'usd' as const, sourceKey: 'backing', releaseDate: false };
  const backing = { key: 'backing', label: 'Backing', kind: 'through_troupe' as const };
  const locked = (overrides: Partial<TermsInput>) =>
    parseTerms(input({ currency: 'usd', sources: [backing], ...overrides }), rules({ lock }));

  it('keeps terms in its currency that keep its source paid through Troupe', () => {
    expect(locked({}).sources).toEqual([{ ...backing, receiverId: null }]);
    expect(
      lockBreaks({ currency: 'usd', sources: locked({}).sources, releaseDate: null }, lock),
    ).toEqual([]);
  });

  it('refuses another currency, and dropping the source or paying it another way', () => {
    expect(problems(() => locked({ currency: 'eur' }))).toEqual([['currency', 'currency_locked']]);
    expect(problems(() => locked({ sources: [] }))).toEqual([['sources', 'source_locked']]);
    expect(problems(() => locked({ sources: [{ ...backing, kind: 'kept' }] }))).toEqual([
      ['sources', 'source_locked'],
    ]);
  });

  it("says nothing of the lock's currency for one Troupe doesn't take", () => {
    expect(problems(() => locked({ currency: 'jpy' }))).toEqual([
      ['currency', 'unsupported_currency'],
    ]);
  });

  it('holds nothing without a lock', () => {
    expect(parseTerms(input({ currency: 'eur' }), rules({ lock: null })).currency).toBe('eur');
  });

  it('keeps a release date while the campaign holds money (#99)', () => {
    const holding = { ...lock, releaseDate: true };
    const terms = (releaseDate: string | null) =>
      parseTerms(
        input({ currency: 'usd', sources: [backing], releaseDate }),
        rules({ lock: holding }),
      );
    expect(terms('2026-04-20').releaseDate).toBe('2026-04-20');
    expect(problems(() => terms(null))).toEqual([['releaseDate', 'release_date_locked']]);
  });
});

describe('the lock the offers on sale put on the terms (#144)', () => {
  const sales = { key: 'sales', label: 'Ticket sales', kind: 'through_troupe' as const };
  const tickets = { key: 'tickets', label: 'Door tickets', kind: 'through_troupe' as const };
  const salesLock: SalesLock = { currency: 'usd', sourceKeys: ['sales', 'tickets'] };
  const knownSourceKeys = new Set(['backing', 'sales', 'tickets']);
  const held = (overrides: Partial<TermsInput>, lock: SalesLock | null = salesLock) =>
    parseTerms(
      input({ currency: 'usd', sources: [sales, tickets], ...overrides }),
      rules({ knownSourceKeys, salesLock: lock }),
    );

  it('keeps terms in its currency that keep every source on sale paid through Troupe', () => {
    expect(held({}).sources.map(({ key }) => key)).toEqual(['sales', 'tickets']);
    expect(salesLockBreaks({ currency: 'usd', sources: held({}).sources }, salesLock)).toEqual([]);
  });

  it('refuses another currency, and dropping a source on sale or paying it another way', () => {
    expect(problems(() => held({ currency: 'eur' }))).toEqual([['currency', 'currency_locked']]);
    expect(problems(() => held({ sources: [sales] }))).toEqual([['sources', 'source_locked']]);
    expect(problems(() => held({ sources: [sales, { ...tickets, kind: 'kept' }] }))).toEqual([
      ['sources', 'source_locked'],
    ]);
  });

  it('says one thing of a field a campaign and an offer both hold', () => {
    const backing = { key: 'backing', label: 'Backing', kind: 'through_troupe' as const };
    const both = rules({
      knownSourceKeys,
      lock: { currency: 'usd', sourceKey: 'backing', releaseDate: false },
      salesLock: { currency: 'usd', sourceKeys: ['sales'] },
    });
    const terms = (overrides: Partial<TermsInput>) =>
      parseTerms(input({ currency: 'usd', sources: [backing, sales], ...overrides }), both);
    expect(problems(() => terms({ currency: 'eur' }))).toEqual([['currency', 'currency_locked']]);
    expect(problems(() => terms({ sources: [] }))).toEqual([['sources', 'source_locked']]);
  });

  it("says nothing of the lock's currency for one Troupe doesn't take", () => {
    expect(problems(() => held({ currency: 'jpy' }))).toEqual([
      ['currency', 'unsupported_currency'],
    ]);
  });

  it('holds nothing with nothing on sale', () => {
    expect(held({ currency: 'eur', sources: [] }, null).currency).toBe('eur');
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
    releaseDate: null,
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
      { userId: ADA, kind: 'share', bps: 6_000 },
      { userId: GRACE, kind: 'share', bps: 4_000 },
    ],
    currency: 'usd',
    sources: [
      defaultSource(),
      { key: 'backing', label: 'Backing', kind: 'through_troupe', receiverId: null },
      { key: 'tickets', label: 'Tickets', kind: 'through_troupe', receiverId: null },
    ],
    costsRepaidFirst: true,
    conceptOwnerId: ADA,
    leaverRule: 'keep_approved',
  };

  /** The diff of equal terms: nothing changed. */
  const unchanged = {
    startDate: null,
    endDate: null,
    releaseDate: null,
    notes: null,
    deliverables: [],
    split: [],
    currency: null,
    sources: [],
    costsRepaidFirst: null,
    conceptOwnerId: null,
    leaverRule: null,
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
        { userId: LINUS, kind: 'share', bps: 1_000 },
        { userId: ADA, kind: 'share', bps: 5_000 },
        { userId: GRACE, kind: 'share', bps: 4_000 },
      ],
    };

    expect(diffTerms(from, to)).toEqual({
      ...unchanged,
      endDate: { from: '2026-04-30', to: '2026-05-15' },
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
        { userId: LINUS, from: null, to: { kind: 'share', bps: 1_000 } },
        { userId: ADA, from: { kind: 'share', bps: 6_000 }, to: { kind: 'share', bps: 5_000 } },
      ],
    });
  });

  it('shows a member who left the split as paid nothing there, and nothing between equals', () => {
    const fewer: Terms = {
      ...from,
      notes: null,
      split: [{ userId: ADA, kind: 'share', bps: 10_000 }],
    };
    expect(diffTerms(from, fewer)).toMatchObject({
      notes: { from: 'First draft.', to: null },
      split: [
        { userId: ADA, from: { kind: 'share', bps: 6_000 }, to: { kind: 'share', bps: 10_000 } },
        { userId: GRACE, from: { kind: 'share', bps: 4_000 }, to: null },
      ],
    });
    expect(diffTerms(from, from)).toEqual(unchanged);
  });

  it('lists changed pay, sources and money terms', () => {
    const to: Terms = {
      ...from,
      releaseDate: '2026-05-15',
      split: [
        { userId: ADA, kind: 'share', bps: 10_000 },
        { userId: GRACE, kind: 'fixed', cents: 50_000 },
      ],
      currency: 'eur',
      sources: [
        defaultSource(),
        { key: 'backing', label: 'The shared upload', kind: 'settled_up', receiverId: GRACE },
        { key: 'deal', label: 'The brand deal', kind: 'settled_up', receiverId: ADA },
      ],
      costsRepaidFirst: false,
      conceptOwnerId: GRACE,
      leaverRule: 'forfeit',
    };

    expect(diffTerms(from, to)).toEqual({
      ...unchanged,
      releaseDate: { from: null, to: '2026-05-15' },
      split: [
        { userId: ADA, from: { kind: 'share', bps: 6_000 }, to: { kind: 'share', bps: 10_000 } },
        {
          userId: GRACE,
          from: { kind: 'share', bps: 4_000 },
          to: { kind: 'fixed', cents: 50_000 },
        },
      ],
      currency: { from: 'usd', to: 'eur' },
      sources: [
        {
          key: 'backing',
          change: 'changed',
          from: from.sources[1],
          to: to.sources[1],
          fields: ['label', 'kind', 'receiverId'],
        },
        { key: 'deal', change: 'added', from: null, to: to.sources[2], fields: [] },
        { key: 'tickets', change: 'removed', from: from.sources[2], to: null, fields: [] },
      ],
      costsRepaidFirst: { from: true, to: false },
      conceptOwnerId: { from: ADA, to: GRACE },
      leaverRule: { from: 'keep_approved', to: 'forfeit' },
    });
  });

  it('tells a changed fixed amount from pay that stayed the same', () => {
    const fixed = (cents: number): Terms => ({
      ...from,
      split: [
        { userId: ADA, kind: 'credit' },
        { userId: GRACE, kind: 'fixed', cents },
      ],
    });
    expect(diffTerms(fixed(10_000), fixed(10_000)).split).toEqual([]);
    expect(diffTerms(fixed(10_000), fixed(12_000)).split).toEqual([
      {
        userId: GRACE,
        from: { kind: 'fixed', cents: 10_000 },
        to: { kind: 'fixed', cents: 12_000 },
      },
    ]);
  });
});

describe('startingTerms', () => {
  const offers = new Map<string, RolePay>([
    ['editor', { kind: 'share', bps: 1_500 }],
    ['thumbnails', { kind: 'fixed', cents: 20_000, currency: 'usd' }],
    ['extra', { kind: 'credit' }],
    ['translator', { kind: 'fixed', cents: 30_000, currency: 'eur' }],
    ['lead', { kind: 'share', bps: 6_000 }],
  ]);

  it("pays each member their role's offer, and what is left to the members without one", () => {
    const terms = startingTerms(
      [
        { userId: ADA, roleId: null },
        { userId: GRACE, roleId: 'editor' },
        { userId: LINUS, roleId: 'thumbnails' },
        { userId: MAYA, roleId: 'extra' },
      ],
      offers,
      ADA,
    );

    expect(terms).toEqual({
      startDate: null,
      endDate: null,
      releaseDate: null,
      notes: null,
      deliverables: [],
      split: [
        { userId: ADA, kind: 'share', bps: 8_500 },
        { userId: GRACE, kind: 'share', bps: 1_500 },
        { userId: LINUS, kind: 'fixed', cents: 20_000 },
        { userId: MAYA, kind: 'credit' },
      ],
      currency: 'usd',
      sources: [defaultSource()],
      costsRepaidFirst: true,
      conceptOwnerId: ADA,
      leaverRule: 'keep_approved',
    });
    // The team can propose it as it is.
    expect(() => parseTerms(terms, rules({ memberIds: [ADA, GRACE, LINUS, MAYA] }))).not.toThrow();
  });

  it('spreads what is left evenly, the earliest first for a basis point over', () => {
    const terms = startingTerms(
      [ADA, GRACE, LINUS].map((userId) => ({ userId, roleId: null })),
      offers,
      ADA,
    );
    expect(terms.split).toEqual([
      { userId: ADA, kind: 'share', bps: 3_334 },
      { userId: GRACE, kind: 'share', bps: 3_333 },
      { userId: LINUS, kind: 'share', bps: 3_333 },
    ]);
  });

  it('takes the currency of the first fixed offer, and an offer in another like no offer', () => {
    const terms = startingTerms(
      [
        { userId: ADA, roleId: null },
        { userId: GRACE, roleId: 'translator' },
        { userId: LINUS, roleId: 'thumbnails' },
      ],
      offers,
      ADA,
    );
    expect(terms.currency).toBe('eur');
    expect(terms.split).toEqual([
      { userId: ADA, kind: 'share', bps: 5_000 },
      { userId: GRACE, kind: 'fixed', cents: 30_000 },
      { userId: LINUS, kind: 'share', bps: 5_000 },
    ]);
  });

  it('leaves offers that overspend, and a role that is gone, for the team to settle', () => {
    const terms = startingTerms(
      [
        { userId: ADA, roleId: null },
        { userId: GRACE, roleId: 'lead' },
        { userId: LINUS, roleId: 'lead' },
        { userId: MAYA, roleId: 'deleted' },
      ],
      offers,
      GRACE,
    );
    expect(terms.split).toEqual([
      { userId: ADA, kind: 'share', bps: 0 },
      { userId: GRACE, kind: 'share', bps: 6_000 },
      { userId: LINUS, kind: 'share', bps: 6_000 },
      { userId: MAYA, kind: 'share', bps: 0 },
    ]);
    expect(terms.conceptOwnerId).toBe(GRACE);
  });
});
