import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  approvedPayout,
  assertStatementVersion,
  buildStatement,
  carriedBalances,
  declinedPayout,
  doneReversal,
  earnedFixed,
  givenBack,
  linesAfter,
  newPayout,
  newTransfer,
  type PaidOut,
  paidSoFar,
  type PayRules,
  type PayTerms,
  payoutAwaiting,
  payoutProgress,
  restatedPayout,
  sameStatement,
  sentStatus,
  type Statement,
  type StatementInput,
  type StatementLine,
  transferKey,
  type TransferReversal,
  unwindLines,
  unwindsFor,
  withPayoutApproval,
} from './payouts.js';
import type { ApprovedDelivery } from './reviews.js';
import type { Deliverable, SplitLine } from './terms.js';

const ADA = 'ada';
const GRACE = 'grace';
const LINUS = 'linus';
const ALAN = 'alan';
const AT = new Date('2027-03-01T10:00:00.000Z');
const LATER = new Date('2027-03-02T10:00:00.000Z');

const share = (userId: string, bps: number): SplitLine => ({ userId, kind: 'share', bps });
const fixed = (userId: string, cents: number): SplitLine => ({ userId, kind: 'fixed', cents });
const deliverable = (key: string, userId: string, quantity = 1): Deliverable => ({
  key,
  userId,
  description: `Deliver ${key}`,
  quantity,
  dueDate: null,
});

/** Ada and Grace share everything evenly, in USD, costs repaid first. */
function rules(overrides: Partial<PayRules> = {}): PayRules {
  return {
    version: 1,
    split: [share(ADA, 5_000), share(GRACE, 5_000)],
    deliverables: [],
    currency: 'usd',
    costsRepaidFirst: true,
    leaverRule: 'keep_approved',
    ...overrides,
  };
}

/** $1,000 held, all of it from one payment under version 1. */
function input(overrides: Partial<StatementInput> = {}): StatementInput {
  return {
    currency: 'usd',
    heldCents: 100_000,
    rules: rules(),
    versions: new Map(),
    uncovered: [{ incomeId: 'i1', agreementVersion: 1, cents: 100_000 }],
    costs: [],
    fixedPaid: new Map(),
    approved: [],
    leavers: new Set(),
    carried: new Map(),
    ...overrides,
  };
}

let deliveries = 0;
/** An approved piece of work for a deliverable, handed in by `submittedBy`. */
function delivered(deliverableKey: string, submittedBy: string, pieces = 1): ApprovedDelivery {
  deliveries += 1;
  const id = `s${String(deliveries)}`;
  const at = new Date(AT.getTime() + deliveries * 60_000);
  return {
    submission: {
      id,
      projectId: 'p',
      taskId: `t${String(deliveries)}`,
      deliverableKey,
      submittedBy,
      status: 'approved',
      currentRevision: 1,
      withdrawnReason: null,
      createdAt: at,
      updatedAt: at,
      version: 1,
    },
    revision: {
      submissionId: id,
      number: 1,
      note: null,
      links: Array.from({ length: pieces }, (_, index) => `https://example.com/${id}/${index}`),
      assetIds: [],
      via: 'web',
      submittedAt: at,
    },
  };
}

const total = (lines: readonly { readonly cents: number }[]) =>
  lines.reduce((sum, { cents }) => sum + cents, 0);

describe('buildStatement (#40)', () => {
  it('repays costs, then pays fixed amounts, then splits the rest by share', () => {
    const statement = buildStatement(
      input({
        rules: rules({ split: [share(ADA, 5_000), share(GRACE, 5_000), fixed(LINUS, 20_000)] }),
        costs: [
          {
            costId: 'c1',
            shares: [
              { userId: GRACE, cents: 10_000 },
              { userId: ADA, cents: 0 },
            ],
          },
        ],
      }),
    );

    expect(statement.lines).toEqual([
      { kind: 'cost_repaid', userId: GRACE, costId: 'c1', cents: 10_000 },
      { kind: 'fixed', userId: LINUS, cents: 20_000 },
      { kind: 'share', userId: ADA, agreementVersion: 1, cents: 35_000 },
      { kind: 'share', userId: GRACE, agreementVersion: 1, cents: 35_000 },
    ]);
    expect(statement.payees).toEqual([
      {
        userId: GRACE,
        grossCents: 45_000,
        recoveredCents: 0,
        transferCents: 45_000,
        costRepaidCents: 10_000,
      },
      {
        userId: LINUS,
        grossCents: 20_000,
        recoveredCents: 0,
        transferCents: 20_000,
        costRepaidCents: 0,
      },
      {
        userId: ADA,
        grossCents: 35_000,
        recoveredCents: 0,
        transferCents: 35_000,
        costRepaidCents: 0,
      },
    ]);
    expect(statement.income).toEqual([{ incomeId: 'i1', agreementVersion: 1, cents: 100_000 }]);
  });

  it('leaves costs to the shares when the terms do not repay them first', () => {
    const statement = buildStatement(
      input({
        rules: rules({ costsRepaidFirst: false }),
        costs: [{ costId: 'c1', shares: [{ userId: GRACE, cents: 10_000 }] }],
      }),
    );
    expect(statement.lines.map(({ kind }) => kind)).toEqual(['share', 'share']);
    expect(total(statement.lines)).toBe(100_000);
  });

  it('pays what it can of costs and fixed amounts in proportion, and the rest waits', () => {
    const owed = buildStatement(
      input({
        heldCents: 15_000,
        uncovered: [{ incomeId: 'i1', agreementVersion: 1, cents: 15_000 }],
        rules: rules({ split: [share(ADA, 10_000), fixed(LINUS, 20_000), fixed(ALAN, 10_000)] }),
      }),
    );
    expect(owed.lines).toEqual([
      { kind: 'fixed', userId: LINUS, cents: 10_000 },
      { kind: 'fixed', userId: ALAN, cents: 5_000 },
    ]);

    const costs = buildStatement(
      input({
        heldCents: 3_000,
        uncovered: [{ incomeId: 'i1', agreementVersion: 1, cents: 3_000 }],
        costs: [
          {
            costId: 'c1',
            shares: [
              { userId: ADA, cents: 4_000 },
              { userId: GRACE, cents: 2_000 },
            ],
          },
          { costId: 'c2', shares: [{ userId: GRACE, cents: 5_000 }] },
        ],
      }),
    );
    expect(costs.lines).toEqual([
      { kind: 'cost_repaid', userId: ADA, costId: 'c1', cents: 2_000 },
      { kind: 'cost_repaid', userId: GRACE, costId: 'c1', cents: 1_000 },
    ]);
  });

  it('pays only what is left of a fixed amount, and only in the terms’ currency', () => {
    const terms = rules({ split: [share(ADA, 10_000), fixed(LINUS, 20_000)] });
    const after = buildStatement(input({ rules: terms, fixedPaid: new Map([[LINUS, 15_000]]) }));
    expect(after.lines[0]).toEqual({ kind: 'fixed', userId: LINUS, cents: 5_000 });

    const cad = buildStatement(
      input({
        currency: 'cad',
        rules: terms,
        costs: [{ costId: 'c1', shares: [{ userId: GRACE, cents: 1_000 }] }],
      }),
    );
    expect(cad.lines.map(({ kind }) => kind)).toEqual(['cost_repaid', 'share']);
    expect(cad.lines[1]).toMatchObject({ userId: ADA, cents: 99_000 });
  });

  it('pays each share as far as its approved work earned it', () => {
    const terms = rules({ deliverables: [deliverable('edit', GRACE, 2)] });
    // Grace delivered one of her two edits: her share weighs half; Ada has nothing to deliver.
    const half = buildStatement(input({ rules: terms, approved: [delivered('edit', GRACE)] }));
    expect(half.lines).toEqual([
      { kind: 'share', userId: ADA, agreementVersion: 1, cents: 66_667 },
      { kind: 'share', userId: GRACE, agreementVersion: 1, cents: 33_333 },
    ]);

    const both = buildStatement(
      input({ rules: terms, approved: [delivered('edit', GRACE), delivered('edit', GRACE)] }),
    );
    expect(both.lines.map(({ cents }) => cents)).toEqual([50_000, 50_000]);

    // More pieces than agreed count for no more.
    const more = buildStatement(input({ rules: terms, approved: [delivered('edit', GRACE, 5)] }));
    expect(more.lines.map(({ cents }) => cents)).toEqual([50_000, 50_000]);
  });

  it('pays whoever finished a part, not whose it was', () => {
    const terms = rules({ deliverables: [deliverable('edit', GRACE)] });
    const statement = buildStatement(input({ rules: terms, approved: [delivered('edit', LINUS)] }));
    expect(statement.lines).toEqual([
      { kind: 'share', userId: ADA, agreementVersion: 1, cents: 50_000 },
      { kind: 'share', userId: LINUS, agreementVersion: 1, cents: 50_000 },
    ]);
  });

  it('splits a fixed amount by who earned it, and pays nobody for parts nobody did', () => {
    const terms = rules({
      split: [share(ADA, 10_000), fixed(GRACE, 30_000)],
      deliverables: [deliverable('edit', GRACE), deliverable('poster', GRACE)],
    });
    const statement = buildStatement(
      input({ rules: terms, approved: [delivered('poster', LINUS)] }),
    );
    expect(statement.lines).toEqual([
      { kind: 'fixed', userId: LINUS, cents: 15_000 },
      { kind: 'share', userId: ADA, agreementVersion: 1, cents: 85_000 },
    ]);
  });

  it('lets a member who left keep their approved work, or forfeit it, as the terms say', () => {
    const terms = rules({ deliverables: [deliverable('edit', GRACE)] });
    const approved = [delivered('edit', GRACE)];
    const kept = buildStatement(input({ rules: terms, approved, leavers: new Set([GRACE]) }));
    expect(kept.lines.map(({ cents }) => cents)).toEqual([50_000, 50_000]);

    const forfeited = buildStatement(
      input({ rules: { ...terms, leaverRule: 'forfeit' }, approved, leavers: new Set([GRACE]) }),
    );
    expect(forfeited.lines).toEqual([
      { kind: 'share', userId: ADA, agreementVersion: 1, cents: 100_000 },
    ]);
  });

  it('holds what nobody earned, and covers only the income it pays out', () => {
    const terms = rules({
      deliverables: [deliverable('edit', GRACE), deliverable('film', ADA)],
    });
    const statement = buildStatement(
      input({
        rules: terms,
        heldCents: 100_000,
        uncovered: [
          { incomeId: 'i1', agreementVersion: 1, cents: 60_000 },
          { incomeId: 'i2', agreementVersion: 1, cents: 40_000 },
        ],
        costs: [{ costId: 'c1', shares: [{ userId: GRACE, cents: 30_000 }] }],
      }),
    );
    expect(statement.lines).toEqual([
      { kind: 'cost_repaid', userId: GRACE, costId: 'c1', cents: 30_000 },
      { kind: 'held', agreementVersion: 1, cents: 70_000 },
    ]);
    expect(statement.income).toEqual([{ incomeId: 'i1', agreementVersion: 1, cents: 30_000 }]);
  });

  it('splits income by the agreement version it was paid under', () => {
    const first: PayTerms = {
      version: 1,
      split: [share(ADA, 5_000), share(GRACE, 5_000)],
      deliverables: [],
    };
    const statement = buildStatement(
      input({
        rules: rules({ version: 2, split: [share(ADA, 10_000)] }),
        versions: new Map([[1, first]]),
        uncovered: [
          { incomeId: 'i1', agreementVersion: 1, cents: 60_000 },
          { incomeId: 'i2', agreementVersion: 2, cents: 30_000 },
          // Paid before any agreement: it counts under the one in force.
          { incomeId: 'i3', agreementVersion: null, cents: 10_000 },
        ],
      }),
    );
    expect(statement.lines).toEqual([
      { kind: 'share', userId: ADA, agreementVersion: 1, cents: 30_000 },
      { kind: 'share', userId: GRACE, agreementVersion: 1, cents: 30_000 },
      { kind: 'share', userId: ADA, agreementVersion: 2, cents: 40_000 },
    ]);
  });

  it("holds an older version's part nobody earned after a newer version's shares", () => {
    const first: PayTerms = {
      version: 1,
      split: [share(ADA, 5_000), share(GRACE, 5_000)],
      deliverables: [deliverable('film', ADA), deliverable('edit', GRACE)],
    };
    const statement = buildStatement(
      input({
        rules: rules({ version: 2, split: [share(ADA, 10_000)] }),
        versions: new Map([[1, first]]),
        uncovered: [
          { incomeId: 'i1', agreementVersion: 1, cents: 60_000 },
          { incomeId: 'i2', agreementVersion: 2, cents: 40_000 },
        ],
      }),
    );
    expect(statement.lines).toEqual([
      { kind: 'share', userId: ADA, agreementVersion: 2, cents: 40_000 },
      { kind: 'held', agreementVersion: 1, cents: 60_000 },
    ]);
  });

  it('takes what a member owes the project from their part before their transfer', () => {
    const statement = buildStatement(
      input({
        costs: [{ costId: 'c1', shares: [{ userId: GRACE, cents: 10_000 }] }],
        carried: new Map([
          [GRACE, 50_000],
          [ADA, 5_000],
        ]),
      }),
    );
    expect(statement.payees).toEqual([
      {
        userId: GRACE,
        grossCents: 55_000,
        recoveredCents: 50_000,
        transferCents: 5_000,
        costRepaidCents: 5_000,
      },
      {
        userId: ADA,
        grossCents: 45_000,
        recoveredCents: 5_000,
        transferCents: 40_000,
        costRepaidCents: 0,
      },
    ]);
  });

  it('compares statements cent for cent, whatever order their keys are in', () => {
    const statement = buildStatement(input({ carried: new Map([[GRACE, 1_000]]) }));
    // As jsonb gives it back: the same values, keys in another order.
    const reordered: Statement = {
      payees: statement.payees.map((payee) => ({
        transferCents: payee.transferCents,
        costRepaidCents: payee.costRepaidCents,
        userId: payee.userId,
        recoveredCents: payee.recoveredCents,
        grossCents: payee.grossCents,
      })),
      lines: statement.lines.map((line) => JSON.parse(JSON.stringify(line)) as StatementLine),
      income: statement.income.map(({ cents, agreementVersion, incomeId }) => ({
        cents,
        agreementVersion,
        incomeId,
      })),
      heldCents: statement.heldCents,
      currency: statement.currency,
    };
    expect(sameStatement(statement, reordered)).toBe(true);
    expect(sameStatement(statement, buildStatement(input({ heldCents: 99_999 })))).toBe(false);
  });
});

/** Members, terms, deliveries, costs and income, made up at random. */
const people = [ADA, GRACE, LINUS, ALAN] as const;
const personArb = fc.constantFrom(...people);
const statementInputArb: fc.Arbitrary<StatementInput> = fc
  .record({
    pay: fc.tuple(
      ...people.map(() =>
        fc.oneof(
          fc.record({
            kind: fc.constant('share' as const),
            bps: fc.integer({ min: 1, max: 10_000 }),
          }),
          fc.record({
            kind: fc.constant('fixed' as const),
            cents: fc.integer({ min: 1, max: 80_000 }),
          }),
          fc.constant({ kind: 'credit' as const }),
        ),
      ),
    ),
    quantities: fc.tuple(...people.map(() => fc.integer({ min: 0, max: 3 }))),
    deliveries: fc.array(fc.tuple(personArb, personArb, fc.integer({ min: 1, max: 3 })), {
      maxLength: 8,
    }),
    // A cost lists each person once.
    costs: fc.array(
      fc.uniqueArray(fc.tuple(personArb, fc.integer({ min: 0, max: 40_000 })), {
        minLength: 1,
        maxLength: 4,
        selector: ([userId]) => userId,
      }),
      { maxLength: 3 },
    ),
    income: fc.array(fc.tuple(fc.integer({ min: 1, max: 200_000 }), fc.constantFrom(1, 2, null)), {
      minLength: 1,
      maxLength: 4,
    }),
    heldPart: fc.double({ min: 0, max: 1, noNaN: true }),
    costsRepaidFirst: fc.boolean(),
    leaverRule: fc.constantFrom('keep_approved' as const, 'forfeit' as const),
    leavers: fc.subarray([...people]),
    carried: fc.array(fc.tuple(personArb, fc.integer({ min: 1, max: 50_000 })), { maxLength: 3 }),
    fixedPaid: fc.array(fc.tuple(personArb, fc.integer({ min: 0, max: 80_000 })), { maxLength: 2 }),
  })
  .map((drawn) => {
    const split = people.map((userId, index) => ({ userId, ...drawn.pay[index]! }));
    const deliverables = people.flatMap((userId, index) =>
      drawn.quantities[index]! > 0
        ? [deliverable(`d-${userId}`, userId, drawn.quantities[index])]
        : [],
    );
    const current = rules({
      version: 2,
      split,
      deliverables,
      costsRepaidFirst: drawn.costsRepaidFirst,
      leaverRule: drawn.leaverRule,
    });
    const first: PayTerms = {
      version: 1,
      split: [share(ADA, 3_000), share(LINUS, 7_000)],
      deliverables: [deliverable('d-linus', LINUS, 2)],
    };
    const uncovered = drawn.income.map(([cents, agreementVersion], index) => ({
      incomeId: `i${String(index)}`,
      agreementVersion,
      cents,
    }));
    const available = total(uncovered);
    return {
      currency: 'usd',
      heldCents: Math.floor(available * drawn.heldPart),
      rules: current,
      versions: new Map([[1, first]]),
      uncovered,
      costs: drawn.costs.map((shares, index) => ({
        costId: `c${String(index)}`,
        shares: shares.map(([userId, cents]) => ({ userId, cents })),
      })),
      fixedPaid: new Map(drawn.fixedPaid),
      approved: drawn.deliveries.map(([owner, submitter, pieces]) =>
        delivered(`d-${owner}`, submitter, pieces),
      ),
      leavers: new Set(drawn.leavers),
      carried: new Map(drawn.carried),
    } satisfies StatementInput;
  });

const ORDER: readonly StatementLine['kind'][] = ['cost_repaid', 'fixed', 'share', 'held'];

describe('buildStatement (properties)', () => {
  it('adds up to exactly what is held, every line above zero, in the agreed order', () => {
    fc.assert(
      fc.property(statementInputArb, (given) => {
        const { lines } = buildStatement(given);
        expect(total(lines)).toBe(given.heldCents);
        expect(lines.every(({ cents }) => Number.isInteger(cents) && cents > 0)).toBe(true);
        const ranks = lines.map(({ kind }) => ORDER.indexOf(kind));
        expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
        if (!given.rules.costsRepaidFirst) {
          expect(lines.some(({ kind }) => kind === 'cost_repaid')).toBe(false);
        }
      }),
    );
  });

  it('never repays a cost or a fixed amount more than is owed', () => {
    fc.assert(
      fc.property(statementInputArb, (given) => {
        const { lines } = buildStatement(given);
        for (const cost of given.costs) {
          for (const { userId, cents } of cost.shares) {
            const repaid = lines
              .filter((line) => line.kind === 'cost_repaid')
              .filter((line) => line.costId === cost.costId && line.userId === userId);
            expect(total(repaid)).toBeLessThanOrEqual(Math.max(cents, 0));
          }
        }
        // Each person's fixed pay is what their approved work earned, less what was paid before.
        const earned = earnedFixed(given.rules, given.approved, given.leavers);
        for (const line of lines) {
          if (line.kind !== 'fixed') continue;
          const owed = (earned.get(line.userId) ?? 0) - (given.fixedPaid.get(line.userId) ?? 0);
          expect(line.cents).toBeLessThanOrEqual(owed);
        }
      }),
    );
  });

  it('pays shares only to whoever earned them, never to a forfeiting leaver', () => {
    fc.assert(
      fc.property(statementInputArb, (given) => {
        const { lines } = buildStatement(given);
        const submitters = new Set(given.approved.map(({ submission }) => submission.submittedBy));
        const owners = new Set(
          [given.rules, ...given.versions.values()].flatMap((terms) =>
            terms.split
              .filter(({ userId }) => !terms.deliverables.some((d) => d.userId === userId))
              .map(({ userId }) => userId),
          ),
        );
        for (const line of lines) {
          if (line.kind !== 'share' && line.kind !== 'fixed') continue;
          expect(submitters.has(line.userId) || owners.has(line.userId)).toBe(true);
          if (given.rules.leaverRule === 'forfeit') {
            expect(given.leavers.has(line.userId)).toBe(false);
          }
        }
      }),
    );
  });

  it('covers the oldest income first, exactly what it pays out', () => {
    fc.assert(
      fc.property(statementInputArb, (given) => {
        const statement = buildStatement(given);
        const held = total(statement.lines.filter(({ kind }) => kind === 'held'));
        expect(total(statement.income)).toBe(given.heldCents - held);
        statement.income.forEach((part, index) => {
          const source = given.uncovered[index]!;
          expect(part.incomeId).toBe(source.incomeId);
          expect(part.cents).toBeLessThanOrEqual(source.cents);
          // Only the last part covered may be partial.
          if (index < statement.income.length - 1) expect(part.cents).toBe(source.cents);
        });
      }),
    );
  });

  it('sends each payee their gross less what they owe, never below zero', () => {
    fc.assert(
      fc.property(statementInputArb, (given) => {
        const statement = buildStatement(given);
        for (const payee of statement.payees) {
          const owed = given.carried.get(payee.userId) ?? 0;
          expect(payee.recoveredCents).toBe(Math.min(owed, payee.grossCents));
          expect(payee.transferCents).toBe(payee.grossCents - payee.recoveredCents);
          expect(payee.costRepaidCents).toBeLessThanOrEqual(payee.transferCents);
          expect(payee.transferCents).toBeGreaterThanOrEqual(0);
        }
        expect(total(statement.payees.map(({ grossCents }) => ({ cents: grossCents })))).toBe(
          total(statement.lines.filter(({ kind }) => kind !== 'held')),
        );
      }),
    );
  });

  it('is the same statement for the same input', () => {
    fc.assert(
      fc.property(statementInputArb, (given) => {
        expect(sameStatement(buildStatement(given), buildStatement(given))).toBe(true);
      }),
    );
  });
});

describe('giving money back after a refund (#40)', () => {
  const lines: StatementLine[] = [
    { kind: 'cost_repaid', userId: GRACE, costId: 'c1', cents: 10_000 },
    { kind: 'fixed', userId: LINUS, cents: 20_000 },
    { kind: 'share', userId: ADA, agreementVersion: 1, cents: 30_000 },
    { kind: 'share', userId: GRACE, agreementVersion: 1, cents: 10_000 },
    { kind: 'held', agreementVersion: 1, cents: 5_000 },
  ];

  it('takes back shares first, then fixed amounts, then costs repaid, never what was held', () => {
    expect(unwindLines(lines, 8_000)).toEqual([
      { index: 2, cents: 6_000 },
      { index: 3, cents: 2_000 },
    ]);
    expect(unwindLines(lines, 45_000)).toEqual([
      { index: 1, cents: 5_000 },
      { index: 2, cents: 30_000 },
      { index: 3, cents: 10_000 },
    ]);
    expect(unwindLines(lines, 70_000)).toEqual([
      { index: 0, cents: 10_000 },
      { index: 1, cents: 20_000 },
      { index: 2, cents: 30_000 },
      { index: 3, cents: 10_000 },
    ]);
    expect(() => unwindLines(lines, 70_001)).toThrow(/give back/);
  });

  it('says what each person gives back, and what their lines hold after', () => {
    const back = unwindLines(lines, 45_000);
    expect(givenBack(lines, back)).toEqual(
      new Map([
        [LINUS, 5_000],
        [ADA, 30_000],
        [GRACE, 10_000],
      ]),
    );
    expect(linesAfter(lines, [{ lines: back }]).map(({ cents }) => cents)).toEqual([
      10_000, 15_000, 0, 0, 5_000,
    ]);
  });

  it('gives back from the newest payout first, each up to what it covers', () => {
    const payout = (id: string, cents: number): PaidOut => ({
      payout: {
        id,
        statement: {
          currency: 'usd',
          heldCents: cents,
          income: [{ incomeId: 'i1', agreementVersion: 1, cents }],
          lines: [{ kind: 'share', userId: ADA, agreementVersion: 1, cents }],
          payees: [],
        },
      },
      unwinds: [],
    });
    const older = payout('p1', 6_000);
    const newer = payout('p2', 4_000);
    expect(unwindsFor('i1', 5_000, [older, newer])).toEqual([
      { payoutId: 'p2', cents: 4_000, lines: [{ index: 0, cents: 4_000 }] },
      { payoutId: 'p1', cents: 1_000, lines: [{ index: 0, cents: 1_000 }] },
    ]);
    // What an unwind gave back already is not given again.
    const unwound: PaidOut = {
      ...newer,
      unwinds: [{ incomeId: 'i1', cents: 4_000, lines: [{ index: 0, cents: 4_000 }] }],
    };
    expect(unwindsFor('i1', 1_000, [older, unwound])).toEqual([
      { payoutId: 'p1', cents: 1_000, lines: [{ index: 0, cents: 1_000 }] },
    ]);
    expect(unwindsFor('i9', 1_000, [older, newer])).toEqual([]);
    expect(paidSoFar([older, unwound]).income).toEqual(new Map([['i1', 6_000]]));
  });

  it('counts what payouts paid of income, fixed amounts and costs, after unwinds', () => {
    const statement = buildStatement(
      input({
        rules: rules({ split: [share(ADA, 10_000), fixed(LINUS, 20_000)] }),
        costs: [{ costId: 'c1', shares: [{ userId: GRACE, cents: 10_000 }] }],
      }),
    );
    const unwind = { incomeId: 'i1', cents: 75_000, lines: unwindLines(statement.lines, 75_000) };
    const so = paidSoFar([{ payout: { id: 'p1', statement }, unwinds: [unwind] }]);
    expect(so.income).toEqual(new Map([['i1', 25_000]]));
    expect(so.fixed).toEqual(new Map([[LINUS, 15_000]]));
    expect(so.costs).toEqual(new Map([[`c1:${GRACE}`, 10_000]]));
  });

  it('carries what a reversal could not take back until later payouts recover it', () => {
    const reversals = [
      { userId: GRACE, carriedCents: 7_000 },
      { userId: ADA, carriedCents: 0 },
      { userId: GRACE, carriedCents: 1_000 },
    ];
    const recovering = buildStatement(input({ carried: new Map([[GRACE, 8_000]]) }));
    expect(carriedBalances(reversals, [])).toEqual(new Map([[GRACE, 8_000]]));
    expect(carriedBalances(reversals, [{ statement: recovering }])).toEqual(new Map());
  });

  it('gives back exactly what it is asked, from lines that hold it (property)', () => {
    fc.assert(
      fc.property(statementInputArb, fc.double({ min: 0, max: 1, noNaN: true }), (given, part) => {
        const { lines } = buildStatement(given);
        const paid = total(lines.filter(({ kind }) => kind !== 'held'));
        const cents = Math.floor(paid * part);
        const back = unwindLines(lines, cents);
        expect(total(back)).toBe(cents);
        for (const { index, cents: taken } of back) {
          const line = lines[index]!;
          expect(line.kind).not.toBe('held');
          expect(taken).toBeGreaterThan(0);
          expect(taken).toBeLessThanOrEqual(line.cents);
        }
        // A kind is touched only once every later kind gave all it had.
        const after = linesAfter(lines, [{ lines: back }]);
        const left = (kind: StatementLine['kind']) =>
          total(after.filter((line) => line.kind === kind));
        if (back.some(({ index }) => lines[index]!.kind === 'fixed')) expect(left('share')).toBe(0);
        if (back.some(({ index }) => lines[index]!.kind === 'cost_repaid')) {
          expect(left('share') + left('fixed')).toBe(0);
        }
      }),
    );
  });
});

describe('a payout', () => {
  const statement = buildStatement(input());
  const proposed = newPayout({
    id: 'p1',
    projectId: 'proj',
    number: 1,
    statement,
    proposedBy: ADA,
    now: AT,
  });

  it('starts proposed at version 1, approved by nobody', () => {
    expect(proposed).toMatchObject({
      status: 'proposed',
      statementVersion: 1,
      currency: 'usd',
      approvals: [],
      approvedAt: null,
      paidAt: null,
    });
    expect(payoutAwaiting(proposed, [ADA, GRACE])).toEqual([ADA, GRACE]);
  });

  it('counts each approval once, and starts again with each new version', () => {
    const once = withPayoutApproval(proposed, GRACE, LATER);
    expect(withPayoutApproval(once, GRACE, LATER)).toBe(once);
    expect(payoutAwaiting(once, [ADA, GRACE])).toEqual([ADA]);

    const restated = restatedPayout(once, buildStatement(input({ heldCents: 90_000 })), LATER);
    expect(restated).toMatchObject({ statementVersion: 2, approvals: [], updatedAt: LATER });
    expect(() => assertStatementVersion(restated, 1)).toThrow(
      expect.objectContaining({
        code: 'payout_statement_superseded',
        details: { statementVersion: 2 },
      }),
    );
    expect(() => assertStatementVersion(restated, 2)).not.toThrow();
    const approved = approvedPayout(restated, LATER);
    expect(() => assertStatementVersion(approved, 2)).toThrow(
      expect.objectContaining({ code: 'payout_not_open' }),
    );
    expect(() => restatedPayout(approved, statement, LATER)).toThrow(
      expect.objectContaining({ code: 'payout_not_open' }),
    );
  });

  it('is declined with a comment of 1 to 1,000 characters, trimmed', () => {
    expect(declinedPayout(proposed, GRACE, '  Not yet.  ', LATER)).toMatchObject({
      status: 'declined',
      declinedBy: GRACE,
      comment: 'Not yet.',
      declinedAt: LATER,
    });
    for (const comment of ['', '   ', 'x'.repeat(1_001)]) {
      expect(() => declinedPayout(proposed, GRACE, comment, LATER)).toThrow(
        expect.objectContaining({ code: 'payout_comment_invalid' }),
      );
    }
    expect(declinedPayout(proposed, GRACE, 'x'.repeat(1_000), LATER).comment).toHaveLength(1_000);
  });

  it('is paying while a transfer is left to send, and paid once none is', () => {
    const approved = approvedPayout(proposed, LATER);
    const sent = { status: 'sent' as const, amountCents: 1 };
    expect(payoutProgress(proposed, [sent], LATER)).toBeNull();
    expect(
      payoutProgress(approved, [sent, { status: 'held', amountCents: 1 }], LATER),
    ).toMatchObject({ status: 'paying' });
    const paying = { ...approved, status: 'paying' as const };
    expect(payoutProgress(paying, [{ status: 'failed', amountCents: 5 }], LATER)).toBeNull();
    // A transfer that a refund took to nothing before it went has nothing left to send.
    expect(
      payoutProgress(paying, [sent, { status: 'pending', amountCents: 0 }], LATER),
    ).toMatchObject({ status: 'paid', paidAt: LATER });
    expect(payoutProgress(approved, [], LATER)).toMatchObject({ status: 'paid' });
  });
});

describe('a transfer', () => {
  const payee = {
    userId: GRACE,
    grossCents: 45_000,
    recoveredCents: 5_000,
    transferCents: 40_000,
    costRepaidCents: 10_000,
  };
  const payout = { id: 'p1', projectId: 'proj', currency: 'usd' as const };

  it('waits, held, for a member whose account cannot receive money', () => {
    const ready = newTransfer({
      id: 't1',
      payout,
      payee,
      membershipId: 'm1',
      ready: true,
      now: AT,
    });
    expect(ready).toMatchObject({
      status: 'pending',
      amountCents: 40_000,
      costRepaidCents: 10_000,
      userId: GRACE,
      stripeTransferId: null,
    });
    expect(
      newTransfer({ id: 't1', payout, payee, membershipId: 'm1', ready: false, now: AT }).status,
    ).toBe('held');
  });

  it('is made once at Stripe per payout, member and amount', () => {
    const transfer = newTransfer({
      id: 't1',
      payout,
      payee,
      membershipId: 'm1',
      ready: true,
      now: AT,
    });
    expect(transferKey(transfer)).toBe('transfer:p1:m1:40000');
    expect(transferKey({ ...transfer, amountCents: 39_000 })).not.toBe(transferKey(transfer));
  });

  it('says how much came back of it', () => {
    expect(sentStatus(100, 0)).toBe('sent');
    expect(sentStatus(100, 40)).toBe('partially_reversed');
    expect(sentStatus(100, 100)).toBe('reversed');
  });

  it('carries what a reversal could not take back', () => {
    const reversal: TransferReversal = {
      id: 'r1',
      unwindId: 'u1',
      payoutId: 'p1',
      projectId: 'proj',
      userId: GRACE,
      transferId: 't1',
      currency: 'usd',
      cents: 5_000,
      reversedCents: 0,
      carriedCents: 0,
      stripeReversalId: null,
      status: 'pending',
      createdAt: AT,
      updatedAt: AT,
    };
    expect(doneReversal(reversal, 5_000, 'trr_1', LATER)).toMatchObject({
      status: 'reversed',
      reversedCents: 5_000,
      carriedCents: 0,
    });
    expect(doneReversal(reversal, 2_000, null, LATER)).toMatchObject({
      status: 'carried',
      reversedCents: 2_000,
      carriedCents: 3_000,
    });
  });
});
