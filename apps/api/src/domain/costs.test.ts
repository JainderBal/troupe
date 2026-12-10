import { describe, expect, it } from 'vitest';
import {
  approvedCost,
  assertReceiptDue,
  cancelledCost,
  checkCostReason,
  completedCost,
  COST_LAPSE_REASONS,
  COST_STATUSES,
  type Cost,
  costAwaiting,
  type CostInput,
  costLapses,
  costPastDeadline,
  type CostReceiptInput,
  type CostRules,
  costUnanimous,
  costUnreleased,
  counteredCost,
  DEFAULT_COST_MAX_CENTS,
  declinedCost,
  fundedCost,
  fundingCost,
  hasApprovedCost,
  lapsedCost,
  MAX_COST_PURPOSE_LENGTH,
  MAX_COST_REASON_LENGTH,
  MAX_COST_RECEIPT_NOTE_LENGTH,
  newCost,
  parseCost,
  parseCostReceipt,
  RECEIPT_DUE_MS,
  receiptDueAt,
  receiptOverdue,
  receiptRemindedCost,
  refundedCost,
  refundingCost,
  RELEASE_HOLD_MS,
  releaseHeldCost,
  releaseHeldUntil,
  releasedCost,
  withCostApproval,
} from './costs.js';
import { Conflict, InvalidState, Validation } from './errors.js';

const NOW = new Date('2026-12-10T10:00:00.000Z');
const DAY = 24 * 60 * 60_000;
const [ADA, GRACE, LINUS] = ['ada', 'grace', 'linus'];

function after(ms: number): Date {
  return new Date(NOW.getTime() + ms);
}

function rules(overrides: Partial<CostRules> = {}): CostRules {
  return {
    now: NOW,
    maxCents: DEFAULT_COST_MAX_CENTS,
    memberIds: [ADA, GRACE, LINUS],
    by: ADA,
    ...overrides,
  };
}

/** $300 for a studio, two weeks to pay, a third each. */
function input(overrides: Partial<CostInput> = {}): CostInput {
  return {
    purpose: 'Studio rental',
    totalCents: 30_000,
    deadline: after(14 * DAY),
    shares: [
      { userId: ADA, amountCents: 10_000 },
      { userId: GRACE, amountCents: 10_000 },
      { userId: LINUS, amountCents: 10_000 },
    ],
    ...overrides,
  };
}

/** Ada's cost, as proposed. */
function proposed(overrides: Partial<CostInput> = {}): Cost {
  return newCost({
    id: 'cost-1',
    projectId: 'project-1',
    taskId: 'task-1',
    proposedBy: ADA,
    byHand: true,
    currency: 'usd',
    terms: parseCost(input(overrides), rules()),
    now: NOW,
  });
}

/** The error `work` throws. */
function failure(work: () => unknown): unknown {
  try {
    work();
  } catch (error) {
    return error;
  }
  throw new Error('It did not fail.');
}

/** Where and why `work` was refused as not valid. */
function fieldErrors(work: () => unknown): { path: string; code: string | undefined }[] {
  const error = failure(work);
  expect(error).toBeInstanceOf(Validation);
  return (error as Validation).fieldErrors.map(({ path, code }) => ({ path, code }));
}

describe('parseCost', () => {
  it('keeps what a version proposes, with the shares in the order members joined', () => {
    const terms = parseCost(
      input({
        purpose: '  Studio\nrental  ',
        shares: [
          { userId: LINUS, amountCents: 10_000 },
          { userId: ADA, amountCents: 10_000 },
          { userId: GRACE, amountCents: 10_000 },
        ],
      }),
      rules(),
    );
    expect(terms).toEqual({
      purpose: 'Studio rental',
      totalCents: 30_000,
      deadline: after(14 * DAY),
      buyerId: ADA,
      receiptRequired: true,
      shares: [
        { userId: ADA, amountCents: 10_000 },
        { userId: GRACE, amountCents: 10_000 },
        { userId: LINUS, amountCents: 10_000 },
      ],
    });
  });

  it('takes the buyer and the receipt rule when given', () => {
    const terms = parseCost(input({ buyerId: GRACE, receiptRequired: false }), rules());
    expect(terms).toMatchObject({ buyerId: GRACE, receiptRequired: false });
  });

  it('lets one member cover it all, with zeros for the rest', () => {
    const shares = [
      { userId: ADA, amountCents: 0 },
      { userId: GRACE, amountCents: 30_000 },
      { userId: LINUS, amountCents: 0 },
    ];
    expect(parseCost(input({ shares }), rules()).shares).toEqual(shares);
  });

  it('turns basis points into amounts that add up to the total to the cent', () => {
    const terms = parseCost(
      input({
        totalCents: 1_000,
        shares: [
          { userId: ADA, bps: 3_333 },
          { userId: GRACE, bps: 3_333 },
          { userId: LINUS, bps: 3_334 },
        ],
      }),
      rules(),
    );
    expect(terms.shares).toEqual([
      { userId: ADA, amountCents: 333 },
      { userId: GRACE, amountCents: 333 },
      { userId: LINUS, amountCents: 334 },
    ]);
    const zero = parseCost(
      input({
        shares: [
          { userId: ADA, bps: 0 },
          { userId: GRACE, bps: 10_000 },
          { userId: LINUS, bps: 0 },
        ],
      }),
      rules(),
    );
    expect(zero.shares.map(({ amountCents }) => amountCents)).toEqual([0, 30_000, 0]);
  });

  it('takes a total from a unit of the currency up to the most allowed', () => {
    const shares = (cents: number) => [
      { userId: ADA, amountCents: cents },
      { userId: GRACE, amountCents: 0 },
      { userId: LINUS, amountCents: 0 },
    ];
    expect(parseCost(input({ totalCents: 100, shares: shares(100) }), rules()).totalCents).toBe(
      100,
    );
    const most = rules({ maxCents: 50_000 });
    expect(parseCost(input({ totalCents: 50_000, shares: shares(50_000) }), most).totalCents).toBe(
      50_000,
    );
    for (const [totalCents, limits] of [
      [99, rules()],
      [50_001, most],
      [DEFAULT_COST_MAX_CENTS + 1, rules()],
      [150.5, rules()],
    ] as const) {
      const error = failure(() => parseCost(input({ totalCents, shares: shares(100) }), limits));
      expect((error as Validation).fieldErrors).toContainEqual(
        expect.objectContaining({ path: 'totalCents', code: 'total_invalid' }),
      );
    }
    expect((failure(() => parseCost(input({ totalCents: 99 }), most)) as Error).message).toBe(
      'A cost is from 1 to 500 units of the currency, in whole cents.',
    );
  });

  it('takes a deadline from a day to 60 days away', () => {
    for (const deadline of [after(DAY), after(60 * DAY)]) {
      expect(parseCost(input({ deadline }), rules()).deadline).toEqual(deadline);
    }
    expect(fieldErrors(() => parseCost(input({ deadline: after(DAY - 1) }), rules()))).toEqual([
      { path: 'deadline', code: 'deadline_too_soon' },
    ]);
    expect(fieldErrors(() => parseCost(input({ deadline: new Date('soon') }), rules()))).toEqual([
      { path: 'deadline', code: 'deadline_too_soon' },
    ]);
    expect(fieldErrors(() => parseCost(input({ deadline: after(60 * DAY + 1) }), rules()))).toEqual(
      [{ path: 'deadline', code: 'deadline_too_late' }],
    );
  });

  it.each([
    ['an empty purpose', { purpose: ' \n ' }, 'purpose', 'purpose_empty'],
    [
      'a purpose too long',
      { purpose: 'a'.repeat(MAX_COST_PURPOSE_LENGTH + 1) },
      'purpose',
      'purpose_too_long',
    ],
    ['a buyer outside the project', { buyerId: 'margaret' }, 'buyerId', 'buyer_not_member'],
  ] as const)('refuses %s', (_label, overrides, path, code) => {
    expect(fieldErrors(() => parseCost(input(overrides), rules()))).toEqual([{ path, code }]);
  });

  it.each([
    [
      'a share for someone outside the project',
      [
        { userId: ADA, amountCents: 10_000 },
        { userId: 'margaret', amountCents: 20_000 },
      ],
      'shares.1.userId',
      'share_not_member',
    ],
    [
      'two shares for one member',
      [
        { userId: ADA, amountCents: 10_000 },
        { userId: ADA, amountCents: 10_000 },
      ],
      'shares.1.userId',
      'share_repeated',
    ],
    [
      'a share as an amount and basis points at once',
      [{ userId: ADA, amountCents: 10_000, bps: 3_334 }],
      'shares.0',
      'share_amount_or_bps',
    ],
    ['a share with neither', [{ userId: ADA }], 'shares.0', 'share_amount_or_bps'],
    [
      'a negative amount',
      [{ userId: ADA, amountCents: -1 }],
      'shares.0.amountCents',
      'share_invalid',
    ],
    [
      'an amount in parts of a cent',
      [{ userId: ADA, amountCents: 0.5 }],
      'shares.0.amountCents',
      'share_invalid',
    ],
    ['too many basis points', [{ userId: ADA, bps: 10_001 }], 'shares.0.bps', 'share_invalid'],
    ['negative basis points', [{ userId: ADA, bps: -1 }], 'shares.0.bps', 'share_invalid'],
    [
      'shares that leave a member out',
      [
        { userId: ADA, amountCents: 15_000 },
        { userId: GRACE, amountCents: 15_000 },
      ],
      'shares',
      'shares_incomplete',
    ],
    [
      'amounts and basis points mixed',
      [
        { userId: ADA, amountCents: 10_000 },
        { userId: GRACE, bps: 3_333 },
        { userId: LINUS, bps: 3_334 },
      ],
      'shares',
      'shares_mixed',
    ],
    [
      "amounts that don't add up to the total",
      [
        { userId: ADA, amountCents: 10_000 },
        { userId: GRACE, amountCents: 10_000 },
        { userId: LINUS, amountCents: 9_999 },
      ],
      'shares',
      'shares_not_total',
    ],
    [
      "basis points that don't add up to 10,000",
      [
        { userId: ADA, bps: 3_333 },
        { userId: GRACE, bps: 3_333 },
        { userId: LINUS, bps: 3_333 },
      ],
      'shares',
      'shares_not_total',
    ],
  ] as const)('refuses %s', (_label, shares, path, code) => {
    expect(fieldErrors(() => parseCost(input({ shares }), rules()))).toEqual([{ path, code }]);
  });

  it('checks every rule at once', () => {
    expect(
      fieldErrors(() =>
        parseCost(
          input({ purpose: '', totalCents: 0, deadline: after(0), buyerId: 'margaret' }),
          rules(),
        ),
      ),
    ).toEqual([
      { path: 'purpose', code: 'purpose_empty' },
      { path: 'totalCents', code: 'total_invalid' },
      { path: 'deadline', code: 'deadline_too_soon' },
      { path: 'buyerId', code: 'buyer_not_member' },
    ]);
    const error = failure(() => parseCost(input({ purpose: '' }), rules())) as Validation;
    expect(error.code).toBe('cost_invalid');
    expect(error.message).toBe('Say what the cost is for.');
  });

  it("leaves the shares unchecked against a total that isn't valid", () => {
    const amounts = input({ totalCents: 0 });
    expect(fieldErrors(() => parseCost(amounts, rules()))).toEqual([
      { path: 'totalCents', code: 'total_invalid' },
    ]);
    const bps = input({
      totalCents: 0,
      shares: [
        { userId: ADA, bps: 5_000 },
        { userId: GRACE, bps: 5_000 },
        { userId: LINUS, bps: 0 },
      ],
    });
    expect(fieldErrors(() => parseCost(bps, rules()))).toEqual([
      { path: 'totalCents', code: 'total_invalid' },
    ]);
  });
});

describe('checkCostReason', () => {
  it('cleans the reason, and refuses an empty one or one too long', () => {
    expect(checkCostReason('  We can borrow it.  ')).toBe('We can borrow it.');
    expect(fieldErrors(() => checkCostReason(' '))).toEqual([
      { path: 'reason', code: 'reason_empty' },
    ]);
    expect(fieldErrors(() => checkCostReason('a'.repeat(MAX_COST_REASON_LENGTH + 1)))).toEqual([
      { path: 'reason', code: 'reason_too_long' },
    ]);
    expect((failure(() => checkCostReason('')) as Validation).code).toBe('cost_reason_invalid');
  });
});

describe('newCost', () => {
  it('is open at version 1, approved by whoever proposed it', () => {
    expect(proposed()).toEqual({
      id: 'cost-1',
      projectId: 'project-1',
      taskId: 'task-1',
      proposedBy: ADA,
      currency: 'usd',
      purpose: 'Studio rental',
      totalCents: 30_000,
      deadline: after(14 * DAY),
      buyerId: ADA,
      receiptRequired: true,
      shares: [
        { userId: ADA, amountCents: 10_000 },
        { userId: GRACE, amountCents: 10_000 },
        { userId: LINUS, amountCents: 10_000 },
      ],
      version: 1,
      versionBy: ADA,
      approvals: [{ userId: ADA, at: NOW }],
      status: 'open',
      decidedBy: null,
      decidedAt: null,
      reason: null,
      lapseReason: null,
      fundedAt: null,
      releaseHeldAt: null,
      releasedAt: null,
      receipt: null,
      receiptRemindedAt: null,
      refundedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    });
  });
});

describe('counteredCost', () => {
  const later = after(DAY);
  const graceRules = rules({ by: GRACE, now: later });
  const split = [
    { userId: ADA, amountCents: 15_000 },
    { userId: GRACE, amountCents: 15_000 },
    { userId: LINUS, amountCents: 0 },
  ];

  it('is the next version, changing what it sends and keeping the rest, approved by its proposer alone', () => {
    const cost = withCostApproval(proposed({ buyerId: GRACE }), LINUS, 1, NOW)!;
    const countered = counteredCost(cost, { basedOnVersion: 1, shares: split }, graceRules);
    expect(countered).toEqual({
      ...cost,
      shares: split,
      version: 2,
      versionBy: GRACE,
      approvals: [{ userId: GRACE, at: later }],
      updatedAt: later,
    });
    // The buyer stays who it was, not whoever counters.
    expect(countered.buyerId).toBe(GRACE);
  });

  it('changes any of the terms', () => {
    const countered = counteredCost(
      proposed(),
      {
        basedOnVersion: 1,
        purpose: 'Studio for two days',
        totalCents: 60_000,
        deadline: after(30 * DAY),
        buyerId: LINUS,
        receiptRequired: false,
        shares: [
          { userId: ADA, bps: 5_000 },
          { userId: GRACE, bps: 5_000 },
          { userId: LINUS, bps: 0 },
        ],
      },
      graceRules,
    );
    expect(countered).toMatchObject({
      purpose: 'Studio for two days',
      totalCents: 60_000,
      deadline: after(30 * DAY),
      buyerId: LINUS,
      receiptRequired: false,
      shares: [
        { userId: ADA, amountCents: 30_000 },
        { userId: GRACE, amountCents: 30_000 },
        { userId: LINUS, amountCents: 0 },
      ],
    });
  });

  it('checks the version as a whole again, the deadline from now', () => {
    expect(
      fieldErrors(() =>
        counteredCost(proposed(), { basedOnVersion: 1, totalCents: 45_000 }, graceRules),
      ),
    ).toEqual([{ path: 'shares', code: 'shares_not_total' }]);
    const soon = proposed({ deadline: after(2 * DAY) });
    expect(
      fieldErrors(() =>
        counteredCost(
          soon,
          { basedOnVersion: 1, shares: split },
          rules({ by: GRACE, now: after(DAY + 1) }),
        ),
      ),
    ).toEqual([{ path: 'deadline', code: 'deadline_too_soon' }]);
  });

  it('refuses a counter-offer that changes nothing', () => {
    expect(
      fieldErrors(() =>
        counteredCost(
          proposed(),
          { basedOnVersion: 1, purpose: 'Studio rental', shares: input().shares },
          graceRules,
        ),
      ),
    ).toEqual([{ path: 'basedOnVersion', code: 'counter_unchanged' }]);
  });

  it('answers only the open version', () => {
    const superseded = failure(() =>
      counteredCost(proposed(), { basedOnVersion: 2, shares: split }, graceRules),
    );
    expect(superseded).toBeInstanceOf(Conflict);
    expect(superseded).toMatchObject({
      code: 'cost_version_superseded',
      details: { version: 1 },
    });
    const declined = declinedCost(proposed(), GRACE, 1, 'Too much.', NOW);
    expect(
      failure(() => counteredCost(declined, { basedOnVersion: 1, shares: split }, graceRules)),
    ).toEqual(expect.objectContaining({ code: 'cost_not_open' }));
  });
});

describe('approving a cost', () => {
  it('adds an approval of the version read, once', () => {
    const cost = proposed();
    const approved = withCostApproval(cost, GRACE, 1, after(1_000))!;
    expect(approved.approvals).toEqual([
      { userId: ADA, at: NOW },
      { userId: GRACE, at: after(1_000) },
    ]);
    expect(approved.updatedAt).toEqual(after(1_000));
    expect(hasApprovedCost(approved, GRACE)).toBe(true);
    expect(withCostApproval(approved, GRACE, 1, after(2_000))).toBeNull();
    expect(withCostApproval(cost, ADA, 1, after(2_000))).toBeNull();
  });

  it('changes nothing once everyone approved that version, and refuses any other', () => {
    const all = withCostApproval(withCostApproval(proposed(), GRACE, 1, NOW)!, LINUS, 1, NOW)!;
    const approved = approvedCost(all, LINUS, after(1_000));
    expect(withCostApproval(approved, GRACE, 1, after(2_000))).toBeNull();
    expect(failure(() => withCostApproval(approved, GRACE, 2, after(2_000)))).toEqual(
      expect.objectContaining({ code: 'cost_not_open' }),
    );
    const declined = declinedCost(proposed(), GRACE, 1, 'Too much.', NOW);
    expect(failure(() => withCostApproval(declined, LINUS, 1, NOW))).toBeInstanceOf(InvalidState);
    expect(failure(() => withCostApproval(proposed(), GRACE, 3, NOW))).toEqual(
      expect.objectContaining({ code: 'cost_version_superseded' }),
    );
  });

  it('waits for everyone with a share, in their order, zero shares too', () => {
    const cost = proposed({
      shares: [
        { userId: ADA, amountCents: 0 },
        { userId: GRACE, amountCents: 30_000 },
        { userId: LINUS, amountCents: 0 },
      ],
    });
    expect(costAwaiting(cost)).toEqual([GRACE, LINUS]);
    expect(costUnanimous(cost)).toBe(false);
    const grace = withCostApproval(cost, GRACE, 1, NOW)!;
    expect(costAwaiting(grace)).toEqual([LINUS]);
    const all = withCostApproval(grace, LINUS, 1, NOW)!;
    expect(costAwaiting(all)).toEqual([]);
    expect(costUnanimous(all)).toBe(true);
    // Once it isn't open, nobody is waited for.
    const approved = approvedCost(all, LINUS, NOW);
    expect(costAwaiting(approved)).toEqual([]);
    expect(costUnanimous(approved)).toBe(false);
    expect(costAwaiting(cancelledCost(cost, ADA, 'Not needed.', NOW))).toEqual([]);
  });

  it('approves the cost with whoever approved last', () => {
    const all = withCostApproval(withCostApproval(proposed(), GRACE, 1, NOW)!, LINUS, 1, NOW)!;
    expect(approvedCost(all, LINUS, after(1_000))).toEqual({
      ...all,
      status: 'approved',
      decidedBy: LINUS,
      decidedAt: after(1_000),
      updatedAt: after(1_000),
    });
    const declined = declinedCost(proposed(), GRACE, 1, 'Too much.', NOW);
    expect(failure(() => approvedCost(declined, LINUS, NOW))).toEqual(
      expect.objectContaining({ code: 'cost_not_open' }),
    );
  });
});

describe('funding a cost (#43)', () => {
  it('collects the shares of an approved cost, and is funded once they are paid', () => {
    const approved = approvedCost(proposed(), LINUS, NOW);
    const funding = fundingCost(approved, after(1_000));
    expect(funding).toMatchObject({ status: 'funding', fundedAt: null, updatedAt: after(1_000) });
    expect(fundedCost(funding, after(2_000))).toMatchObject({
      status: 'funded',
      fundedAt: after(2_000),
      updatedAt: after(2_000),
    });
    expect(fundedCost(approved, after(2_000))).toMatchObject({ status: 'funded' });
  });

  it('asks for no share of a cost that is not approved, nor funds one that ended', () => {
    const open = proposed();
    expect(() => fundingCost(open, NOW)).toThrow(/is open, not approved/);
    expect(() => fundedCost(open, NOW)).toThrow(/is open: it can't be funded/);
    const cancelled = cancelledCost(open, ADA, 'Not needed.', NOW);
    expect(() => fundedCost(cancelled, NOW)).toThrow(/is cancelled: it can't be funded/);
  });
});

describe('declinedCost', () => {
  it('ends the cost with why, even after approving it', () => {
    const approvedByGrace = withCostApproval(proposed(), GRACE, 1, NOW)!;
    expect(declinedCost(approvedByGrace, GRACE, 1, ' Too much. ', after(1_000))).toEqual({
      ...approvedByGrace,
      status: 'declined',
      decidedBy: GRACE,
      decidedAt: after(1_000),
      reason: 'Too much.',
      updatedAt: after(1_000),
    });
  });

  it("is for others than the version's proposer, answering the open version, with a reason", () => {
    const own = failure(() => declinedCost(proposed(), ADA, 1, 'Changed my mind.', NOW));
    expect(own).toBeInstanceOf(Conflict);
    expect(own).toMatchObject({ code: 'own_version' });
    // Ada answers Grace's version like anyone else.
    const countered = counteredCost(
      proposed(),
      {
        basedOnVersion: 1,
        shares: [
          { userId: ADA, amountCents: 30_000 },
          { userId: GRACE, amountCents: 0 },
          { userId: LINUS, amountCents: 0 },
        ],
      },
      rules({ by: GRACE }),
    );
    expect(declinedCost(countered, ADA, 2, 'Too much for me.', NOW).status).toBe('declined');
    expect(failure(() => declinedCost(countered, LINUS, 1, 'No.', NOW))).toEqual(
      expect.objectContaining({ code: 'cost_version_superseded' }),
    );
    expect(fieldErrors(() => declinedCost(proposed(), GRACE, 1, '', NOW))).toEqual([
      { path: 'reason', code: 'reason_empty' },
    ]);
  });
});

describe('cancelling a cost', () => {
  it('cancels an open or approved cost, with who and why', () => {
    const all = withCostApproval(withCostApproval(proposed(), GRACE, 1, NOW)!, LINUS, 1, NOW)!;
    for (const cost of [proposed(), approvedCost(all, LINUS, NOW)]) {
      expect(cancelledCost(cost, ADA, 'We borrowed one.', after(1_000))).toEqual({
        ...cost,
        status: 'cancelled',
        decidedBy: ADA,
        decidedAt: after(1_000),
        reason: 'We borrowed one.',
        updatedAt: after(1_000),
      });
    }
  });

  it('refuses a cost that ended, or no reason', () => {
    const declined = declinedCost(proposed(), GRACE, 1, 'Too much.', NOW);
    const ended = failure(() => cancelledCost(declined, ADA, 'Done.', NOW));
    expect(ended).toBeInstanceOf(InvalidState);
    expect(ended).toMatchObject({ code: 'cost_ended', details: { status: 'declined' } });
    expect(fieldErrors(() => cancelledCost(proposed(), ADA, ' ', NOW))).toEqual([
      { path: 'reason', code: 'reason_empty' },
    ]);
  });

  it('is cancelled by Troupe with its reason, and nobody as who', () => {
    expect(lapsedCost(proposed(), 'member_left', after(1_000))).toEqual({
      ...proposed(),
      status: 'cancelled',
      decidedAt: after(1_000),
      lapseReason: 'member_left',
      updatedAt: after(1_000),
    });
    // One everyone approved was ended by nobody too.
    const all = withCostApproval(withCostApproval(proposed(), GRACE, 1, NOW)!, LINUS, 1, NOW)!;
    expect(lapsedCost(approvedCost(all, LINUS, NOW), 'member_joined', after(1_000))).toMatchObject({
      status: 'cancelled',
      decidedBy: null,
      decidedAt: after(1_000),
      reason: null,
    });
    const cancelled = cancelledCost(proposed(), ADA, 'Not needed.', NOW);
    expect(failure(() => lapsedCost(cancelled, 'member_joined', NOW))).toEqual(
      expect.objectContaining({ code: 'cost_ended' }),
    );
  });

  it("lapses when the team changes or the project is cancelled; once completed, only while open; once its deadline passes, unfunded; and once its buyer can't be paid, funded", () => {
    const lapsing = Object.fromEntries(
      COST_LAPSE_REASONS.map((reason) => [
        reason,
        COST_STATUSES.filter((status) => costLapses({ status }, reason)),
      ]),
    );
    expect(lapsing).toEqual({
      member_joined: ['open', 'approved', 'funding', 'funded'],
      member_left: ['open', 'approved', 'funding', 'funded'],
      project_completed: ['open'],
      project_cancelled: ['open', 'approved', 'funding', 'funded'],
      deadline_passed: ['open', 'approved', 'funding'],
      buyer_not_ready: ['funded'],
    });
    expect(COST_STATUSES.filter((status) => costUnreleased({ status }))).toEqual([
      'open',
      'approved',
      'funding',
      'funded',
    ]);
  });
});

/** Ada's cost, approved, and funded a day after it was proposed. */
function funded(overrides: Partial<CostInput> = {}): Cost {
  return fundedCost(approvedCost(proposed(overrides), LINUS, NOW), after(DAY));
}

/** Ada's cost, its money released to her two days after it was proposed. */
function released(): Cost {
  return releasedCost(funded(), after(2 * DAY));
}

describe('releasing a cost (#44)', () => {
  it('waits for its buyer a week after funding, or until its deadline if that is later', () => {
    // Funded on day 1 with a deadline on day 14: the deadline is later.
    expect(releaseHeldUntil(funded())).toEqual(after(14 * DAY));
    // Funded on day 1 with a deadline on day 2: a week after funding is later.
    expect(RELEASE_HOLD_MS).toBe(7 * DAY);
    expect(releaseHeldUntil(funded({ deadline: after(2 * DAY) }))).toEqual(after(8 * DAY));
    expect(() => releaseHeldUntil(proposed())).toThrow(/Only a funded cost/);
  });

  it('holds the money of a funded cost once, keeping when it was first held', () => {
    const held = releaseHeldCost(funded(), after(2 * DAY));
    expect(held).toEqual({
      ...funded(),
      releaseHeldAt: after(2 * DAY),
      updatedAt: after(2 * DAY),
    });
    expect(releaseHeldCost(held, after(3 * DAY))).toBe(held);
    expect(() => releaseHeldCost(proposed(), NOW)).toThrow(/only a funded cost's release is held/);
  });

  it('releases only a funded cost, held or not, which can then never be cancelled', () => {
    const held = releaseHeldCost(funded(), after(2 * DAY));
    expect(releasedCost(held, after(3 * DAY))).toEqual({
      ...held,
      status: 'released',
      releasedAt: after(3 * DAY),
      updatedAt: after(3 * DAY),
    });
    expect(() => releasedCost(approvedCost(proposed(), LINUS, NOW), NOW)).toThrow(
      /is approved: only a funded cost is released/,
    );
    expect(() => releasedCost(released(), NOW)).toThrow(/is released: only a funded cost/);
    expect(failure(() => cancelledCost(released(), ADA, 'Not needed.', NOW))).toEqual(
      expect.objectContaining({ code: 'cost_ended' }),
    );
    for (const reason of COST_LAPSE_REASONS) {
      expect(costLapses(released(), reason)).toBe(false);
      expect(failure(() => lapsedCost(released(), reason, NOW))).toBeInstanceOf(InvalidState);
    }
  });

  it('is cancelled at its deadline only while not everyone has paid', () => {
    const deadline = after(14 * DAY);
    const just = new Date(deadline.getTime() - 1);
    for (const cost of [proposed(), approvedCost(proposed(), LINUS, NOW)]) {
      expect(costPastDeadline(cost, just)).toBe(false);
      expect(costPastDeadline(cost, deadline)).toBe(true);
    }
    const funding = fundingCost(approvedCost(proposed(), LINUS, NOW), NOW);
    expect(costPastDeadline(funding, deadline)).toBe(true);
    // Once everyone paid, its buyer gets the money even after the deadline.
    expect(costPastDeadline(funded(), deadline)).toBe(false);
    expect(costPastDeadline(released(), deadline)).toBe(false);
    expect(costPastDeadline(cancelledCost(proposed(), ADA, 'No.', NOW), deadline)).toBe(false);
  });
});

describe("a cost's receipt (#44)", () => {
  const receipt: CostReceiptInput = { assetId: 'asset-1', spentCents: 29_000, note: ' Cash. ' };

  it('is due two weeks after the money is released, and members hear of it once', () => {
    const cost = released();
    const due = new Date(after(2 * DAY).getTime() + RECEIPT_DUE_MS);
    expect(RECEIPT_DUE_MS).toBe(14 * DAY);
    expect(receiptDueAt(cost)).toEqual(due);
    expect(receiptOverdue(cost, new Date(due.getTime() - 1))).toBe(false);
    expect(receiptOverdue(cost, due)).toBe(true);
    const reminded = receiptRemindedCost(cost, due);
    expect(reminded).toEqual({ ...cost, receiptRemindedAt: due, updatedAt: due });
    expect(receiptOverdue(reminded, after(60 * DAY))).toBe(false);
    const done = completedCost(cost, parseCostReceipt(cost, receipt, DEFAULT_COST_MAX_CENTS), due);
    expect(receiptOverdue(done, after(60 * DAY))).toBe(false);
    expect(() => receiptDueAt(funded())).toThrow(/Only a released cost/);
  });

  it("is shown only once the cost's money is released, and only once", () => {
    expect(() => {
      assertReceiptDue(released());
    }).not.toThrow();
    const done = completedCost(released(), { assetId: null, spentCents: 0, note: null }, NOW);
    for (const cost of [proposed(), funded(), done]) {
      const error = failure(() => {
        assertReceiptDue(cost);
      });
      expect(error).toBeInstanceOf(InvalidState);
      expect(error).toMatchObject({ code: 'cost_not_released', details: { status: cost.status } });
    }
    expect(failure(() => completedCost(done, done.receipt!, NOW))).toMatchObject({
      message: 'This cost has its receipt already.',
    });
  });

  it('completes the cost with what was spent, its file and a trimmed note', () => {
    const cost = released();
    const parsed = parseCostReceipt(cost, receipt, DEFAULT_COST_MAX_CENTS);
    expect(parsed).toEqual({ assetId: 'asset-1', spentCents: 29_000, note: 'Cash.' });
    expect(completedCost(cost, parsed, after(3 * DAY))).toEqual({
      ...cost,
      status: 'completed',
      receipt: { ...parsed, at: after(3 * DAY) },
      updatedAt: after(3 * DAY),
    });
    // A cost that needs no receipt is done with what was spent alone, even nothing.
    const noFile = released();
    const loose = { ...noFile, receiptRequired: false };
    expect(parseCostReceipt(loose, { spentCents: 0 }, DEFAULT_COST_MAX_CENTS)).toEqual({
      assetId: null,
      spentCents: 0,
      note: null,
    });
  });

  it('reports every rule a receipt breaks at once', () => {
    const cost = released();
    expect(
      fieldErrors(() =>
        parseCostReceipt(cost, { assetId: null, spentCents: -1, note: '  ' }, 50_000),
      ),
    ).toEqual([
      { path: 'assetId', code: 'receipt_missing' },
      { path: 'spentCents', code: 'spent_invalid' },
      { path: 'note', code: 'note_invalid' },
    ]);
    expect(
      fieldErrors(() => parseCostReceipt(cost, { ...receipt, spentCents: 1.5 }, 50_000)),
    ).toEqual([{ path: 'spentCents', code: 'spent_invalid' }]);
    expect(
      fieldErrors(() => parseCostReceipt(cost, { ...receipt, spentCents: 50_001 }, 50_000)),
    ).toEqual([{ path: 'spentCents', code: 'spent_too_high' }]);
    const longest = 'é'.repeat(MAX_COST_RECEIPT_NOTE_LENGTH);
    expect(parseCostReceipt(cost, { ...receipt, note: longest }, 50_000).note).toBe(longest);
    expect(
      fieldErrors(() => parseCostReceipt(cost, { ...receipt, note: `${longest}é` }, 50_000)),
    ).toEqual([{ path: 'note', code: 'note_invalid' }]);
    expect(failure(() => parseCostReceipt(cost, { spentCents: 10 }, 50_000))).toMatchObject({
      code: 'cost_receipt_invalid',
      message: 'This cost needs a receipt: attach its file.',
    });
  });
});

describe('refunding a cost (#44)', () => {
  it('refunds a cancelled cost, keeping who ended it and why, until every share is back', () => {
    const cancelled = lapsedCost(funded(), 'buyer_not_ready', after(9 * DAY));
    const refunding = refundingCost(cancelled, after(9 * DAY));
    expect(refunding).toEqual({ ...cancelled, status: 'refunding', updatedAt: after(9 * DAY) });
    expect(refundedCost(refunding, after(10 * DAY))).toEqual({
      ...refunding,
      status: 'refunded',
      refundedAt: after(10 * DAY),
      updatedAt: after(10 * DAY),
    });
    // Nothing more ends it once it is being refunded.
    expect(costUnreleased(refunding)).toBe(false);
    expect(failure(() => cancelledCost(refunding, ADA, 'No.', NOW))).toBeInstanceOf(InvalidState);
  });

  it('refunds only a cancelled cost, and marks refunded only one being refunded', () => {
    expect(() => refundingCost(funded(), NOW)).toThrow(/is funded: only a cancelled cost/);
    const cancelled = cancelledCost(proposed(), ADA, 'No.', NOW);
    expect(() => refundedCost(cancelled, NOW)).toThrow(/is cancelled, not refunding/);
  });
});
