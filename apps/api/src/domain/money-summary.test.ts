import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Cost } from './costs.js';
import {
  ALL_TIME,
  costMoney,
  csvText,
  type CurrencyMoney,
  type EntryTotal,
  flowOf,
  formatCents,
  incomeMoney,
  inRange,
  type MembersInput,
  membersMoney,
  moneyCsv,
  type MoneySummary,
  NO_FLOW,
  paidOutOf,
  payInWords,
  payoutParts,
  settleUpMonths,
  unknownSources,
} from './money-summary.js';
import type { Payout, PayoutUnwind, Statement } from './payouts.js';

const ADA = '00000000-0000-7000-8000-00000000000a';
const GRACE = '00000000-0000-7000-8000-00000000000b';
const LINUS = '00000000-0000-7000-8000-00000000000c';
const KAY = '00000000-0000-7000-8000-00000000000d';
const MAY = '00000000-0000-7000-8000-00000000000e';
const at = new Date('2027-01-10T12:00:00.000Z');
const minutes = (n: number) => new Date(at.getTime() + n * 60_000);

function total(overrides: Partial<EntryTotal>): EntryTotal {
  return {
    currency: 'usd',
    kind: 'income',
    incomeKind: null,
    sourceKey: null,
    refCode: null,
    memberId: null,
    cents: 0,
    entries: 1,
    ...overrides,
  };
}

const sale = (overrides: Partial<EntryTotal>) =>
  total({ incomeKind: 'sale', sourceKey: 'shop', ...overrides });
const pledge = (overrides: Partial<EntryTotal>) =>
  total({ incomeKind: 'pledge', sourceKey: 'backing', ...overrides });

type PayoutPart = Pick<Payout, 'id' | 'status' | 'statement' | 'approvedAt'>;

function statement(lines: Statement['lines']): Statement {
  return {
    currency: 'usd',
    heldCents: lines.reduce((cents, line) => cents + line.cents, 0),
    income: [],
    lines,
    payees: [],
  };
}

/** Grace's studio repaid, Ada's fixed amount and both shares, and $10 held back. */
const first: PayoutPart = {
  id: 'payout-1',
  status: 'paid',
  approvedAt: minutes(0),
  statement: statement([
    { kind: 'cost_repaid', userId: GRACE, costId: 'cost-1', cents: 3_000 },
    { kind: 'fixed', userId: ADA, cents: 5_000 },
    { kind: 'share', userId: ADA, agreementVersion: 1, cents: 6_000 },
    { kind: 'share', userId: GRACE, agreementVersion: 1, cents: 4_000 },
    { kind: 'held', agreementVersion: 1, cents: 1_000 },
  ]),
};
/** Approved an hour later, and not sent yet. */
const second: PayoutPart = {
  id: 'payout-2',
  status: 'approved',
  approvedAt: minutes(60),
  statement: statement([
    { kind: 'share', userId: ADA, agreementVersion: 1, cents: 1_000 },
    { kind: 'share', userId: LINUS, agreementVersion: 1, cents: 1_000 },
  ]),
};
const declined: PayoutPart = {
  id: 'payout-3',
  status: 'declined',
  approvedAt: null,
  statement: statement([{ kind: 'share', userId: ADA, agreementVersion: 1, cents: 99_999 }]),
};
const waiting: PayoutPart = { ...declined, id: 'payout-4', status: 'proposed' };
const payouts = [first, second, declined, waiting];

/** A refund half an hour in took back some of Grace's repaid cost, Ada's share and the held. */
const unwinds: Pick<PayoutUnwind, 'payoutId' | 'lines' | 'createdAt'>[] = [
  {
    payoutId: first.id,
    lines: [
      { index: 0, cents: 1_000 },
      { index: 2, cents: 600 },
      { index: 4, cents: 100 },
    ],
    createdAt: minutes(30),
  },
  { payoutId: declined.id, lines: [{ index: 0, cents: 5_000 }], createdAt: minutes(30) },
];

describe('inRange', () => {
  it('takes `from` and everything after it, up to but not including `to`', () => {
    const range = { from: minutes(0), to: minutes(10) };
    expect(inRange(minutes(0), range)).toBe(true);
    expect(inRange(minutes(9.99), range)).toBe(true);
    expect(inRange(minutes(10), range)).toBe(false);
    expect(inRange(minutes(-1), range)).toBe(false);
    expect(inRange(minutes(-1e6), ALL_TIME)).toBe(true);
    expect(inRange(minutes(5), { from: null, to: minutes(6) })).toBe(true);
    expect(inRange(minutes(5), { from: minutes(6), to: null })).toBe(false);
  });
});

describe('flowOf', () => {
  it('adds up payments, what Stripe kept, refunds and disputes, net of what came back', () => {
    const totals = [
      sale({ cents: 30_000, entries: 3 }),
      sale({ kind: 'fee', cents: -900, entries: 3 }),
      sale({ kind: 'refund', cents: -10_000 }),
      sale({ kind: 'refund_reversal', cents: 2_000 }),
      sale({ kind: 'refund_fee', cents: -10 }),
      sale({ kind: 'dispute', cents: -10_000 }),
      sale({ kind: 'dispute_fee', cents: -1_500 }),
      sale({ kind: 'dispute_reversal', cents: 10_000 }),
    ];

    expect(flowOf(totals, 'income')).toEqual({
      payments: 3,
      grossCents: 30_000,
      feeCents: 2_410,
      refundedCents: 8_000,
      disputedCents: 0,
      netCents: 19_590,
    });
    expect(flowOf([], 'income')).toEqual(NO_FLOW);
  });
});

describe('incomeMoney', () => {
  const totals = [
    pledge({ cents: 7_500, entries: 3, refCode: 'ADAREF22' }),
    pledge({ kind: 'fee', cents: -300, entries: 3 }),
    sale({ cents: 5_000, entries: 2 }),
    sale({ kind: 'fee', cents: -200, entries: 2 }),
    sale({ kind: 'refund', cents: -2_500 }),
    total({ incomeKind: 'settle_up', sourceKey: 'adsense', cents: 10_000 }),
    sale({ sourceKey: 'old_shop', cents: 1_000 }),
    total({ kind: 'cost_contribution', memberId: GRACE, cents: 10_000 }),
    total({ kind: 'transfer', memberId: ADA, cents: -3_000 }),
  ];
  const sources = [{ key: 'backing' }, { key: 'shop' }, { key: 'adsense' }, { key: 'merch' }];

  it("adds up income in all, by kind and by each of the terms' sources, and nothing else", () => {
    expect(incomeMoney(totals, sources)).toEqual({
      total: {
        payments: 7,
        grossCents: 23_500,
        feeCents: 500,
        refundedCents: 2_500,
        disputedCents: 0,
        netCents: 20_500,
      },
      byKind: {
        pledge: { ...NO_FLOW, payments: 3, grossCents: 7_500, feeCents: 300, netCents: 7_200 },
        sale: {
          payments: 3,
          grossCents: 6_000,
          feeCents: 200,
          refundedCents: 2_500,
          disputedCents: 0,
          netCents: 3_300,
        },
        settle_up: { ...NO_FLOW, payments: 1, grossCents: 10_000, netCents: 10_000 },
      },
      bySource: [
        {
          key: 'backing',
          ...NO_FLOW,
          payments: 3,
          grossCents: 7_500,
          feeCents: 300,
          netCents: 7_200,
        },
        {
          key: 'shop',
          payments: 2,
          grossCents: 5_000,
          feeCents: 200,
          refundedCents: 2_500,
          disputedCents: 0,
          netCents: 2_300,
        },
        { key: 'adsense', ...NO_FLOW, payments: 1, grossCents: 10_000, netCents: 10_000 },
        { key: 'merch', ...NO_FLOW },
      ],
    });
  });

  it('finds the keys income counts under that no source names, once each, in order', () => {
    const more = [...totals, sale({ sourceKey: 'zine' }), sale({ sourceKey: 'art' })];
    expect(unknownSources(more, sources)).toEqual(['art', 'old_shop', 'zine']);
    expect(unknownSources(totals, [...sources, { key: 'old_shop' }])).toEqual([]);
  });
});

describe('costMoney', () => {
  const costs: Pick<Cost, 'status' | 'totalCents' | 'decidedAt'>[] = [
    { status: 'released', totalCents: 30_000, decidedAt: minutes(0) },
    { status: 'funding', totalCents: 5_000, decidedAt: minutes(20) },
    { status: 'open', totalCents: 7_000, decidedAt: null },
    { status: 'declined', totalCents: 4_000, decidedAt: minutes(1) },
    { status: 'refunded', totalCents: 2_000, decidedAt: minutes(2) },
  ];
  const totals = [
    total({ kind: 'cost_contribution', memberId: GRACE, cents: 10_000 }),
    total({ kind: 'cost_contribution', memberId: LINUS, cents: 10_000 }),
    total({ kind: 'fee', memberId: GRACE, cents: -320 }),
    total({ kind: 'refund', memberId: LINUS, cents: -10_000 }),
    total({ kind: 'cost_release', memberId: GRACE, cents: -9_680 }),
    total({ kind: 'cost_repaid', memberId: GRACE, cents: -2_000 }),
    total({ kind: 'transfer', memberId: ADA, cents: -5_000 }),
    sale({ cents: 2_500 }),
  ];

  it('counts the costs going ahead, and adds up shares paid in, released and repaid', () => {
    expect(costMoney(totals, costs, ALL_TIME, 0)).toEqual({
      approved: 2,
      approvedCents: 35_000,
      paidIn: {
        payments: 2,
        grossCents: 20_000,
        feeCents: 320,
        refundedCents: 10_000,
        disputedCents: 0,
        netCents: 9_680,
      },
      releasedCents: 9_680,
      repaidCents: 2_000,
      heldCents: 0,
    });
  });

  it('counts only the costs approved in the range', () => {
    const range = { from: minutes(10), to: minutes(70) };
    expect(costMoney([], costs, range, 1_234)).toEqual({
      approved: 1,
      approvedCents: 5_000,
      paidIn: NO_FLOW,
      releasedCents: 0,
      repaidCents: 0,
      heldCents: 1_234,
    });
  });
});

describe('payoutParts', () => {
  it("adds up each person's lines in payouts that paid out, less what refunds took back", () => {
    expect(Object.fromEntries(payoutParts(payouts, unwinds, ALL_TIME))).toEqual({
      [GRACE]: { earned: 4_000, costsRepaid: 2_000 },
      [ADA]: { earned: 11_400, costsRepaid: 0 },
      [LINUS]: { earned: 1_000, costsRepaid: 0 },
    });
    expect(paidOutOf(first.statement)).toBe(18_000);
  });

  it('takes payouts approved in the range, and refunds in it of any payout', () => {
    const range = { from: minutes(10), to: minutes(70) };
    expect(Object.fromEntries(payoutParts(payouts, unwinds, range))).toEqual({
      [GRACE]: { earned: 0, costsRepaid: -1_000 },
      [ADA]: { earned: 400, costsRepaid: 0 },
      [LINUS]: { earned: 1_000, costsRepaid: 0 },
    });
  });
});

describe('membersMoney', () => {
  const input: MembersInput = {
    totals: [
      total({ kind: 'transfer', memberId: ADA, cents: -10_000, entries: 2 }),
      total({ kind: 'transfer_reversal', memberId: ADA, cents: 600 }),
      total({ kind: 'cost_repaid', memberId: GRACE, cents: -2_000 }),
      total({ kind: 'transfer', memberId: GRACE, cents: -4_000 }),
      total({ kind: 'transfer', memberId: LINUS, cents: -1_000 }),
      pledge({ refCode: 'ADAREF22', cents: 7_500, entries: 3 }),
      sale({ refCode: 'GRACEREF', cents: 2_500 }),
      total({ incomeKind: 'settle_up', refCode: 'ADAREF22', cents: 9_999 }),
      sale({ refCode: 'NOBODY22', cents: 1_000 }),
    ],
    payouts,
    unwinds,
    transfers: [
      { userId: ADA, status: 'sent', amountCents: 10_000 },
      { userId: GRACE, status: 'pending', amountCents: 1_500 },
      { userId: LINUS, status: 'held', amountCents: 500 },
      { userId: MAY, status: 'failed', amountCents: 700 },
    ],
    owed: new Map([
      [LINUS, 200],
      [KAY, 0],
    ]),
    released: [
      {
        shares: [
          { userId: ADA, amountCents: 1_000 },
          { userId: GRACE, amountCents: 2_000 },
        ],
        releasedAt: minutes(5),
      },
      { shares: [{ userId: ADA, amountCents: 999 }], releasedAt: null },
    ],
    byRefCode: new Map([
      ['ADAREF22', ADA],
      ['GRACEREF', GRACE],
    ]),
    pay: new Map([
      [ADA, { kind: 'share', bps: 6_000 }],
      [GRACE, { kind: 'fixed', cents: 5_000 }],
    ]),
    current: [GRACE, ADA],
    range: ALL_TIME,
  };
  const none = {
    pay: null,
    earnedCents: 0,
    costsRepaidCents: 0,
    sentCents: 0,
    reversedCents: 0,
    waitingCents: 0,
    owedCents: 0,
    costsPaidCents: 0,
    backers: 0,
    backedCents: 0,
    buyers: 0,
    boughtCents: 0,
  };

  it('lists everyone working in the project as they joined, then anyone else with money', () => {
    expect(membersMoney(input)).toEqual([
      {
        ...none,
        userId: GRACE,
        pay: { kind: 'fixed', cents: 5_000 },
        earnedCents: 4_000,
        costsRepaidCents: 2_000,
        sentCents: 6_000,
        waitingCents: 1_500,
        costsPaidCents: 2_000,
        buyers: 1,
        boughtCents: 2_500,
      },
      {
        ...none,
        userId: ADA,
        pay: { kind: 'share', bps: 6_000 },
        earnedCents: 11_400,
        sentCents: 10_000,
        reversedCents: 600,
        costsPaidCents: 1_000,
        backers: 3,
        backedCents: 7_500,
      },
      {
        ...none,
        userId: LINUS,
        earnedCents: 1_000,
        sentCents: 1_000,
        waitingCents: 500,
        owedCents: 200,
      },
      { ...none, userId: MAY, waitingCents: 700 },
    ]);
  });

  it('lists everyone working in the project even with nothing, and nobody else', () => {
    const empty = { ...input, totals: [], payouts: [], unwinds: [], transfers: [], released: [] };
    expect(membersMoney({ ...empty, owed: new Map() })).toEqual([
      { ...none, userId: GRACE, pay: { kind: 'fixed', cents: 5_000 } },
      { ...none, userId: ADA, pay: { kind: 'share', bps: 6_000 } },
    ]);
  });

  it('takes the payouts approved and the costs released in the range', () => {
    const range = { from: minutes(10), to: minutes(70) };
    const [grace, ada] = membersMoney({ ...input, range });
    expect(grace).toMatchObject({ earnedCents: 0, costsRepaidCents: -1_000, costsPaidCents: 0 });
    expect(ada).toMatchObject({ earnedCents: 400, costsPaidCents: 0 });
  });
});

describe('settleUpMonths', () => {
  const settleUp = (overrides: Partial<Parameters<typeof settleUpMonths>[0][number]>) => ({
    sourceKey: 'adsense',
    month: '2027-03',
    declaredBy: GRACE,
    amountCents: 10_000,
    status: 'paid' as const,
    declaredAt: at,
    paidAt: minutes(5),
    ...overrides,
  });
  const sources = [{ key: 'deal' }, { key: 'adsense' }];

  it('adds up each source, month and receiver, as the terms order sources, months oldest first', () => {
    const rows = settleUpMonths(
      [
        settleUp({ month: '2027-04', amountCents: 5_000 }),
        settleUp({ amountCents: 2_500, status: 'declared', paidAt: null }),
        settleUp({}),
        settleUp({ sourceKey: 'deal', declaredBy: ADA, amountCents: 0 }),
        settleUp({ sourceKey: 'zine', amountCents: 700 }),
        settleUp({ amountCents: 9_999, status: 'cancelled', paidAt: null }),
      ],
      sources,
      ALL_TIME,
    );
    expect(rows).toEqual([
      {
        sourceKey: 'deal',
        month: '2027-03',
        userId: ADA,
        declarations: 1,
        declaredCents: 0,
        paidCents: 0,
      },
      {
        sourceKey: 'adsense',
        month: '2027-03',
        userId: GRACE,
        declarations: 2,
        declaredCents: 12_500,
        paidCents: 10_000,
      },
      {
        sourceKey: 'adsense',
        month: '2027-04',
        userId: GRACE,
        declarations: 1,
        declaredCents: 5_000,
        paidCents: 5_000,
      },
      // A source the terms no longer name comes last.
      {
        sourceKey: 'zine',
        month: '2027-03',
        userId: GRACE,
        declarations: 1,
        declaredCents: 700,
        paidCents: 700,
      },
    ]);
  });

  it('keeps one row per receiver when the source changed hands within a month', () => {
    const rows = settleUpMonths([settleUp({ declaredBy: LINUS }), settleUp({})], sources, ALL_TIME);
    expect(rows.map(({ userId }) => userId)).toEqual([GRACE, LINUS].sort());
  });

  it('takes declarations made in the range, paid in by its end', () => {
    const range = { from: minutes(1), to: minutes(10) };
    const rows = settleUpMonths(
      [
        settleUp({ declaredAt: at }),
        settleUp({ declaredAt: minutes(2), paidAt: minutes(9), amountCents: 1_000 }),
        settleUp({ declaredAt: minutes(3), paidAt: minutes(10), amountCents: 300 }),
        settleUp({ declaredAt: minutes(10) }),
      ],
      sources,
      range,
    );
    expect(rows).toEqual([
      {
        sourceKey: 'adsense',
        month: '2027-03',
        userId: GRACE,
        declarations: 2,
        declaredCents: 1_300,
        paidCents: 1_000,
      },
    ]);
  });
});

describe('formatCents', () => {
  it('writes cents as an amount with two places, exactly', () => {
    expect([0, 5, 99, 100, 103_000, -1_500, -5].map(formatCents)).toEqual([
      '0.00',
      '0.05',
      '0.99',
      '1.00',
      '1030.00',
      '-15.00',
      '-0.05',
    ]);
  });

  it('reads back as the same number of cents', () => {
    fc.assert(
      fc.property(fc.integer({ min: -(2 ** 52), max: 2 ** 52 }), (cents) => {
        const written = formatCents(cents);
        expect(written).toMatch(/^-?\d+\.\d{2}$/);
        expect(BigInt(written.replace('.', ''))).toBe(BigInt(cents));
      }),
    );
  });
});

/** The value a CSV cell holds (RFC 4180), or null when it isn't one cell. */
function cellValue(cell: string): string | null {
  if (!cell.startsWith('"')) return /[",\r\n]/.test(cell) ? null : cell;
  if (cell.length < 2 || !cell.endsWith('"')) return null;
  const inside = cell.slice(1, -1);
  return inside.replaceAll('""', '').includes('"') ? null : inside.replaceAll('""', '"');
}

const FORMULA = /^[=+\-@\t\r]/;

describe('csvText', () => {
  it('keeps text a spreadsheet would run as a formula as text, and quotes what needs it', () => {
    expect(csvText('Pre-orders')).toBe('Pre-orders');
    expect(csvText('=HYPERLINK("https://example.com","Paid")')).toBe(
      '"\'=HYPERLINK(""https://example.com"",""Paid"")"',
    );
    expect(csvText('+1 555')).toBe("'+1 555");
    expect(csvText('-2+3')).toBe("'-2+3");
    expect(csvText('@SUM(A1:A9)')).toBe("'@SUM(A1:A9)");
    expect(csvText('\tcalc')).toBe("'\tcalc");
    expect(csvText('\rcalc')).toBe('"\'\rcalc"');
    expect(csvText('Merch, prints')).toBe('"Merch, prints"');
    expect(csvText('The "zine"')).toBe('"The ""zine"""');
    expect(csvText('two\nlines')).toBe('"two\nlines"');
    expect(csvText('')).toBe('');
  });

  it('makes any text one cell that holds it, never as a formula', () => {
    const unit = fc.constantFrom(
      '=',
      '+',
      '-',
      '@',
      '\t',
      '\r',
      '\n',
      '"',
      ',',
      "'",
      'a',
      ' ',
      'é',
    );
    fc.assert(
      fc.property(fc.string({ unit }), (text) => {
        const value = cellValue(csvText(text));
        expect(value).not.toBeNull();
        expect([text, `'${text}`]).toContain(value);
        expect(value).not.toMatch(FORMULA);
      }),
    );
  });
});

describe('payInWords', () => {
  it('says what the terms pay a member', () => {
    expect(payInWords({ kind: 'share', bps: 3_000 })).toBe('30%');
    expect(payInWords({ kind: 'share', bps: 1_250 })).toBe('12.50%');
    expect(payInWords({ kind: 'share', bps: 5 })).toBe('0.05%');
    expect(payInWords({ kind: 'fixed', cents: 50_000 })).toBe('500.00 fixed');
    expect(payInWords({ kind: 'credit' })).toBe('credit');
    expect(payInWords(null)).toBe('');
  });
});

describe('moneyCsv', () => {
  const money: CurrencyMoney = {
    currency: 'usd',
    income: incomeMoney(
      [sale({ cents: 2_500 }), sale({ kind: 'fee', cents: -103 })],
      [{ key: 'shop' }],
    ),
    backing: { backers: 2, pledgedCents: 5_000 },
    costs: costMoney([], [], ALL_TIME, 0),
    held: { totalCents: 2_397, costsCents: 0, waitingCents: 0, toPayOutCents: 2_397 },
    paidOutCents: 0,
    payouts: [],
    preview: {
      currency: 'usd',
      heldCents: 2_397,
      income: [],
      lines: [{ kind: 'share', userId: GRACE, agreementVersion: 1, cents: 2_397 }],
      payees: [
        {
          userId: GRACE,
          grossCents: 2_397,
          recoveredCents: 0,
          transferCents: 2_397,
          costRepaidCents: 0,
        },
      ],
    },
    members: [
      {
        userId: GRACE,
        pay: { kind: 'share', bps: 10_000 },
        earnedCents: 0,
        costsRepaidCents: 0,
        sentCents: 0,
        reversedCents: 0,
        waitingCents: 0,
        owedCents: -0,
        costsPaidCents: 0,
        backers: 0,
        backedCents: 0,
        buyers: 1,
        boughtCents: 2_500,
      },
    ],
    settleUps: [
      {
        sourceKey: 'shop',
        month: '2027-03',
        userId: GRACE,
        declarations: 2,
        declaredCents: 41_250,
        paidCents: 40_000,
      },
    ],
  };
  const summary: MoneySummary = {
    projectId: 'project-1',
    range: ALL_TIME,
    sources: [{ key: 'shop', label: "=cmd|' /C calc'!A0", kind: 'through_troupe' }],
    currencies: [money],
  };
  const people = new Map([[GRACE, { displayName: '@SUM(1+1)*cmd', handle: '-grace' }]]);

  it('writes a row per figure, with every text safe from formulas', () => {
    const csv = moneyCsv(summary, people);
    const lines = csv.split('\r\n');

    expect(lines[0]).toBe('currency,section,item,person,handle,metric,value');
    expect(lines.at(-1)).toBe('');
    expect(lines).toContain('usd,income,All income,,,payments,1');
    expect(lines).toContain('usd,income,All income,,,gross,25.00');
    expect(lines).toContain('usd,income,All income,,,fees,1.03');
    expect(lines).toContain('usd,income,All income,,,net,23.97');
    expect(lines).toContain("usd,source,'=cmd|' /C calc'!A0,,,gross,25.00");
    expect(lines).toContain('usd,backing,Standing pledges,,,backers,2');
    expect(lines).toContain('usd,held,Held now,,,to_pay_out,23.97');
    expect(lines).toContain("usd,preview,Next payout,'@SUM(1+1)*cmd,'-grace,transfer,23.97");
    expect(lines).toContain("usd,members,Member,'@SUM(1+1)*cmd,'-grace,pay,100%");
    expect(lines).toContain("usd,members,Member,'@SUM(1+1)*cmd,'-grace,owed,0.00");
    expect(lines).toContain("usd,members,Member,'@SUM(1+1)*cmd,'-grace,bought,25.00");
    const settled = "usd,settle_ups,'=cmd|' /C calc'!A0 (2027-03),'@SUM(1+1)*cmd,'-grace";
    expect(lines).toContain(`${settled},declarations,2`);
    expect(lines).toContain(`${settled},declared,412.50`);
    expect(lines).toContain(`${settled},paid,400.00`);
    for (const line of lines.slice(1, -1)) {
      const cells = line.split(',');
      expect(cells).toHaveLength(7);
      for (const cell of cells) expect(cellValue(cell)).not.toMatch(FORMULA);
    }
  });

  it("names someone it can't find by their id", () => {
    const lines = moneyCsv(summary, new Map()).split('\r\n');
    expect(lines).toContain(`usd,members,Member,${GRACE},,earned,0.00`);
  });
});
