import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  type BalanceMove,
  type ChargeMoves,
  disputeStatusOf,
  entryDraftsFor,
  entryKey,
  heldOf,
  holdingsOf,
  INCOME_KINDS,
  incomeStatus,
  PAYMENT_METADATA,
  type PaymentTag,
  paymentMetadata,
  readPaymentTag,
  settlementOf,
  UnsupportedSettlement,
} from './ledger.js';
import { REF_CODE_ALPHABET, REF_CODE_LENGTH } from './memberships.js';
import { SUPPORTED_CURRENCIES } from './money.js';
import { DEFAULT_SOURCE_KEY } from './terms.js';

const PROJECT_ID = '0190b5c4-7f5e-7a3c-9d2e-6c1f0a8b4e21';
const ORIGIN_ID = '0190b5c4-7f5e-7a3c-9d2e-6c1f0a8b4e22';
const AT = new Date('2026-12-09T10:00:00.000Z');

const TAG: PaymentTag = {
  projectId: PROJECT_ID,
  kind: 'sale',
  sourceKey: DEFAULT_SOURCE_KEY,
  originId: ORIGIN_ID,
  refCode: '7K2M9QXA',
};

function move(id: string, amountCents: number, feeCents = 0, currency = 'usd'): BalanceMove {
  return { id, amountCents, feeCents, netCents: amountCents - feeCents, currency, createdAt: AT };
}

const NOTHING: ChargeMoves = { balance: null, refunds: [], disputes: [] };

describe('readPaymentTag', () => {
  it("reads Troupe's metadata, with what it may leave out as null", () => {
    expect(readPaymentTag({ ...paymentMetadata(TAG), order: '42' })).toEqual({
      ok: true,
      tag: TAG,
    });
    expect(
      readPaymentTag({
        [PAYMENT_METADATA.projectId]: PROJECT_ID,
        [PAYMENT_METADATA.kind]: 'pledge',
        [PAYMENT_METADATA.sourceKey]: ORIGIN_ID,
      }),
    ).toEqual({
      ok: true,
      tag: {
        projectId: PROJECT_ID,
        kind: 'pledge',
        sourceKey: ORIGIN_ID,
        originId: null,
        refCode: null,
      },
    });
  });

  it("calls a payment that names no project someone else's", () => {
    expect(readPaymentTag({})).toEqual({ ok: false, reason: 'untagged' });
    expect(readPaymentTag({ [PAYMENT_METADATA.kind]: 'sale' })).toEqual({
      ok: false,
      reason: 'untagged',
    });
  });

  it.each([
    ['projectId', 'project-1'],
    ['kind', 'tip'],
    ['sourceKey', 'youtube'],
    ['originId', 'order-42'],
    ['refCode', 'ILOVEYOU'],
  ] as const)('names the field that is malformed: %s', (field, value) => {
    const metadata = { ...paymentMetadata(TAG), [PAYMENT_METADATA[field]]: value };
    expect(readPaymentTag(metadata)).toEqual({ ok: false, reason: 'malformed', field });
  });

  it('finds a missing kind or source key malformed', () => {
    for (const field of ['kind', 'sourceKey'] as const) {
      const metadata: Record<string, string> = paymentMetadata(TAG);
      delete metadata[PAYMENT_METADATA[field]];
      expect(readPaymentTag(metadata)).toEqual({ ok: false, reason: 'malformed', field });
    }
  });

  it('reads back any tag it writes', () => {
    const refCode = fc.string({
      unit: fc.constantFrom(...REF_CODE_ALPHABET),
      minLength: REF_CODE_LENGTH,
      maxLength: REF_CODE_LENGTH,
    });
    const tags = fc.record({
      projectId: fc.uuid(),
      kind: fc.constantFrom(...INCOME_KINDS),
      sourceKey: fc.oneof(fc.constant(DEFAULT_SOURCE_KEY), fc.uuid()),
      originId: fc.option(fc.uuid(), { nil: null }),
      refCode: fc.option(refCode, { nil: null }),
    });
    fc.assert(
      fc.property(tags, (tag) => {
        expect(readPaymentTag(paymentMetadata(tag))).toEqual({ ok: true, tag });
      }),
    );
  });
});

describe('entryDraftsFor', () => {
  it("records a payment and Stripe's fee, as Stripe moved them", () => {
    expect(entryDraftsFor({ ...NOTHING, balance: move('txn_1', 2_500, 103) })).toEqual([
      {
        kind: 'income',
        cents: 2_500,
        currency: 'usd',
        balanceTransactionId: 'txn_1',
        occurredAt: AT,
      },
      { kind: 'fee', cents: -103, currency: 'usd', balanceTransactionId: 'txn_1', occurredAt: AT },
    ]);
  });

  it('records nothing before Stripe has settled a payment', () => {
    expect(entryDraftsFor(NOTHING)).toEqual([]);
    expect(
      entryDraftsFor({
        ...NOTHING,
        refunds: [{ id: 're_1', balance: null, failureBalance: null }],
      }),
    ).toEqual([]);
  });

  it('records a payment Stripe converted in the currency it settled in', () => {
    const drafts = entryDraftsFor({ ...NOTHING, balance: move('txn_1', 3_400, 129, 'cad') });
    expect(drafts.map(({ currency }) => currency)).toEqual(['cad', 'cad']);
  });

  it("records refunds, a fee they returned, and a failed refund's money coming back", () => {
    const drafts = entryDraftsFor({
      balance: move('txn_1', 2_500, 103),
      refunds: [
        { id: 're_1', balance: move('txn_2', -1_000), failureBalance: null },
        { id: 're_2', balance: move('txn_3', -1_500, -30), failureBalance: move('txn_4', 1_500) },
      ],
      disputes: [],
    });
    expect(
      drafts.map(({ kind, cents, balanceTransactionId }) => [kind, cents, balanceTransactionId]),
    ).toEqual([
      ['income', 2_500, 'txn_1'],
      ['fee', -103, 'txn_1'],
      ['refund', -1_000, 'txn_2'],
      ['refund', -1_500, 'txn_3'],
      ['refund_fee', 30, 'txn_3'],
      ['refund_reversal', 1_500, 'txn_4'],
    ]);
  });

  it("records a dispute's withdrawal and fee, and the money reinstated when it is won", () => {
    const drafts = entryDraftsFor({
      balance: move('txn_1', 2_500, 103),
      refunds: [],
      disputes: [
        {
          id: 'du_1',
          status: 'won',
          balances: [move('txn_2', -2_500, 1_500), move('txn_3', 2_500)],
        },
      ],
    });
    expect(drafts.slice(2).map(({ kind, cents }) => [kind, cents])).toEqual([
      ['dispute', -2_500],
      ['dispute_fee', -1_500],
      ['dispute_reversal', 2_500],
    ]);
  });

  it("refuses money settled in a currency Troupe doesn't keep accounts in", () => {
    expect(() => entryDraftsFor({ ...NOTHING, balance: move('txn_1', 2_500, 103, 'jpy') })).toThrow(
      UnsupportedSettlement,
    );
  });

  it('keys an entry by its balance transaction and kind', () => {
    expect(entryKey({ balanceTransactionId: 'txn_1', kind: 'fee' })).toBe('txn_1:fee');
  });
});

describe('entryDraftsFor (properties)', () => {
  const moveArb = fc.record({
    amountCents: fc.integer({ min: -1_000_000, max: 1_000_000 }),
    feeCents: fc.integer({ min: -5_000, max: 5_000 }),
    currency: fc.constantFrom(...SUPPORTED_CURRENCIES),
  });
  const optionalMove = fc.option(moveArb, { nil: null });

  /** A charge with every kind of balance transaction, each with an id of its own. */
  const charges = fc
    .record({
      balance: optionalMove,
      refunds: fc.array(fc.record({ balance: optionalMove, failureBalance: optionalMove }), {
        maxLength: 4,
      }),
      disputes: fc.array(fc.array(moveArb, { maxLength: 2 }), { maxLength: 2 }),
    })
    .map((shape) => {
      const moves: BalanceMove[] = [];
      const withId = (drawn: { amountCents: number; feeCents: number; currency: string }) => {
        const made = move(
          `txn_${String(moves.length + 1)}`,
          drawn.amountCents,
          drawn.feeCents,
          drawn.currency,
        );
        moves.push(made);
        return made;
      };
      const charge: ChargeMoves = {
        balance: shape.balance === null ? null : withId(shape.balance),
        refunds: shape.refunds.map((refund, index) => ({
          id: `re_${String(index)}`,
          balance: refund.balance === null ? null : withId(refund.balance),
          failureBalance: refund.failureBalance === null ? null : withId(refund.failureBalance),
        })),
        disputes: shape.disputes.map((balances, index) => ({
          id: `du_${String(index)}`,
          status: 'needs_response',
          balances: balances.map(withId),
        })),
      };
      return { charge, moves };
    });

  it("adds up to each balance transaction's net, with no entry of zero", () => {
    fc.assert(
      fc.property(charges, ({ charge, moves }) => {
        const drafts = entryDraftsFor(charge);
        for (const { id, netCents } of moves) {
          const cents = drafts
            .filter(({ balanceTransactionId }) => balanceTransactionId === id)
            .reduce((sum, draft) => sum + draft.cents, 0);
          expect(cents).toBe(netCents);
        }
        expect(drafts.every(({ cents }) => cents !== 0)).toBe(true);
      }),
    );
  });

  it('holds what Stripe holds for the charge, in each currency', () => {
    fc.assert(
      fc.property(charges, ({ charge, moves }) => {
        const holdings = holdingsOf(entryDraftsFor(charge));
        for (const currency of SUPPORTED_CURRENCIES) {
          const net = moves
            .filter((made) => made.currency === currency)
            .reduce((sum, made) => sum + made.netCents, 0);
          expect(holdings.find((holding) => holding.currency === currency)?.cents ?? 0).toBe(net);
        }
      }),
    );
  });

  it('keeps one entry of each kind per balance transaction', () => {
    fc.assert(
      fc.property(charges, ({ charge }) => {
        const keys = entryDraftsFor(charge).map(entryKey);
        expect(new Set(keys).size).toBe(keys.length);
      }),
    );
  });
});

describe('disputeStatusOf', () => {
  it("takes an open or lost dispute's status over one that cost nothing", () => {
    expect(disputeStatusOf([])).toBeNull();
    expect(disputeStatusOf([{ status: 'won' }])).toBe('won');
    expect(disputeStatusOf([{ status: 'won' }, { status: 'needs_response' }])).toBe(
      'needs_response',
    );
    expect(disputeStatusOf([{ status: 'lost' }, { status: 'prevented' }])).toBe('lost');
  });
});

describe('incomeStatus', () => {
  const paid = { settled: true, amountCents: 2_500, refundedCents: 0, disputeStatus: null };

  it("waits for Stripe's fee before anything else", () => {
    expect(incomeStatus({ ...paid, settled: false, refundedCents: 2_500 })).toBe('pending_fee');
  });

  it('follows refunds', () => {
    expect(incomeStatus(paid)).toBe('recorded');
    expect(incomeStatus({ ...paid, refundedCents: 1 })).toBe('partially_refunded');
    expect(incomeStatus({ ...paid, refundedCents: 2_500 })).toBe('refunded');
  });

  it('is disputed while a dispute is open, and once one is lost', () => {
    for (const disputeStatus of [
      'warning_needs_response',
      'needs_response',
      'under_review',
      'lost',
    ]) {
      expect(incomeStatus({ ...paid, refundedCents: 2_500, disputeStatus })).toBe('disputed');
    }
    for (const disputeStatus of ['won', 'warning_closed', 'prevented']) {
      expect(incomeStatus({ ...paid, disputeStatus })).toBe('recorded');
    }
  });
});

describe('settlementOf', () => {
  it("is the balance transaction's gross, fee and net, in its currency", () => {
    expect(settlementOf(move('txn_1', 3_400, 129, 'cad'))).toEqual({
      balanceTransactionId: 'txn_1',
      grossCents: 3_400,
      feeCents: 129,
      netCents: 3_271,
      currency: 'cad',
    });
    expect(() => settlementOf(move('txn_1', 3_400, 129, 'jpy'))).toThrow(UnsupportedSettlement);
  });
});

describe('holdingsOf', () => {
  it('adds up the entries in each currency, in order of currency', () => {
    expect(holdingsOf([])).toEqual([]);
    expect(
      holdingsOf([
        { currency: 'usd', cents: 2_500 },
        { currency: 'cad', cents: 3_400 },
        { currency: 'usd', cents: -103 },
        { currency: 'aud', cents: -10 },
      ]),
    ).toEqual([
      { currency: 'aud', cents: -10 },
      { currency: 'cad', cents: 3_400 },
      { currency: 'usd', cents: 2_397 },
    ]);
  });
});

describe('heldOf (#44)', () => {
  it('is what Stripe holds of a payment: what was paid, less its fee, refunds and disputes', () => {
    expect(heldOf({ ...NOTHING, balance: move('txn_1', 10_000, 320) })).toEqual({
      cents: 9_680,
      currency: 'usd',
    });
    expect(
      heldOf({
        balance: move('txn_1', 10_000, 320),
        refunds: [{ id: 're_1', balance: move('txn_2', -2_000), failureBalance: null }],
        disputes: [{ id: 'du_1', status: 'lost', balances: [move('txn_3', -8_000, 1_500)] }],
      }),
    ).toEqual({ cents: -1_820, currency: 'usd' });
  });

  it('is in the currency Stripe settled the payment in', () => {
    expect(heldOf({ ...NOTHING, balance: move('txn_1', 13_600, 420, 'cad') })).toEqual({
      cents: 13_180,
      currency: 'cad',
    });
  });

  it('is unknown until Stripe has settled the payment and each of its refunds', () => {
    expect(heldOf(NOTHING)).toBeNull();
    expect(
      heldOf({
        balance: move('txn_1', 10_000, 320),
        refunds: [{ id: 're_1', balance: null, failureBalance: null }],
        disputes: [],
      }),
    ).toBeNull();
  });
});
