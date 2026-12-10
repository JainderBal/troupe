import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import {
  INCOME_KINDS,
  INCOME_STATUSES,
  type Income,
  LEDGER_ENTRY_KINDS,
  type LedgerEntry,
  MISMATCH_CODES,
  type Reconciliation,
} from '../../domain/ledger.js';
import { SUPPORTED_CURRENCIES } from '../../domain/money.js';
import {
  type CurrencyMoney,
  type Flow,
  type MoneyRange,
  paidOutOf,
} from '../../domain/money-summary.js';
import { PAYOUT_STATUSES } from '../../domain/payouts.js';
import { SOURCE_KINDS } from '../../domain/terms.js';
import type { LedgerService } from '../../services/ledger.js';
import type { Earnings, MoneyPage, MoneyService, OwnMoney } from '../../services/money.js';
import type { ReconciliationService } from '../../services/reconciliations.js';
import { actorOf } from '../middleware/authentication.js';
import { PageQuerySchema, problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';
import {
  PayeeSchema,
  StatementLineSchema,
  StatementSchema,
  toLine,
  toPayee,
  toStatement,
} from './payouts.js';
import { MemberPaySchema } from './terms.js';

const CurrencySchema = z.enum(SUPPORTED_CURRENCIES).openapi({ example: 'usd' });

const SettlementSchema = z
  .object({
    balanceTransactionId: z.string().openapi({ example: 'txn_1Q2w3E4r5T6y7U8i' }),
    grossCents: z.number().int(),
    feeCents: z.number().int().openapi({ description: 'What Stripe kept.' }),
    netCents: z.number().int().openapi({ description: 'What the project holds of it.' }),
    currency: CurrencySchema.openapi({
      description:
        "The currency Stripe settled it in: the payment's own, unless Stripe converted it.",
    }),
  })
  .openapi('Settlement', {
    description: 'What Stripe kept of a payment and what the project holds, to the cent.',
  });

const IncomeSchema = z
  .object({
    id: z.uuid(),
    projectId: z.uuid(),
    kind: z.enum(INCOME_KINDS).openapi({
      description:
        'A pledge (#98), a sale (#38), or a settle-up of money one member received (#100).',
    }),
    sourceKey: z
      .string()
      .openapi({ description: 'The revenue source of the terms it counts under.' }),
    originId: z
      .uuid()
      .nullable()
      .openapi({ description: 'The pledge, offer or settle-up it pays for.' }),
    refCode: z.string().nullable().openapi({
      description: 'The ref code of the member whose link brought the payer, if one did.',
    }),
    paymentIntentId: z.string().openapi({ example: 'pi_1Q2w3E4r5T6y7U8i' }),
    chargeId: z.string().openapi({ example: 'ch_1Q2w3E4r5T6y7U8i' }),
    amountCents: z.number().int().openapi({ description: 'What the payer paid.' }),
    currency: CurrencySchema,
    settlement: SettlementSchema.nullable().openapi({ description: 'Null while `pending_fee`.' }),
    refundedCents: z.number().int().openapi({ description: 'How much went back to the payer.' }),
    disputeStatus: z.string().nullable().openapi({
      description: "Its dispute's status, as Stripe has it: `needs_response`, `won`, `lost`…",
    }),
    status: z.enum(INCOME_STATUSES).openapi({
      description:
        '`pending_fee` until Troupe has read what Stripe kept, then `recorded`, ' +
        '`partially_refunded` or `refunded`; `disputed` while a dispute is open, and once one ' +
        'is lost.',
    }),
    agreementVersion: z.number().int().nullable().openapi({
      description:
        'The version of the agreement in force when it was paid; a payout splits it by that.',
    }),
    payerEmail: z
      .string()
      .nullable()
      .openapi({ description: 'Owners only; null for everyone else.' }),
    payerCountry: z.string().nullable().openapi({
      description: 'ISO 3166 alpha-2. Owners only; null for everyone else.',
      example: 'CA',
    }),
    paidAt: z.iso.datetime(),
    recordedAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .openapi('Income', {
    description:
      'One payment into the project (#39), recorded once when Stripe says it succeeded. It is ' +
      'never split here: a payout splits it by its agreement version.',
  });

const LedgerEntrySchema = z
  .object({
    id: z.uuid(),
    projectId: z.uuid(),
    kind: z.enum(LEDGER_ENTRY_KINDS),
    cents: z.number().int().openapi({ description: 'Money in is positive, money out negative.' }),
    currency: CurrencySchema,
    incomeId: z.uuid().nullable(),
    memberId: z.uuid().nullable(),
    balanceTransactionId: z.string().nullable().openapi({
      description: "The Stripe balance transaction it mirrors; null for Troupe's own movements.",
    }),
    occurredAt: z.iso.datetime().openapi({ description: 'When the money moved.' }),
    recordedAt: z.iso.datetime(),
  })
  .openapi('LedgerEntry', {
    description:
      "One line of the project's ledger (#39), which is append-only: a correction is a new entry.",
  });

const HoldingSchema = z
  .object({ currency: CurrencySchema, cents: z.number().int() })
  .openapi('Holding', { description: 'What the project holds in one currency.' });

const RefundsOwedSchema = z
  .object({
    currency: CurrencySchema,
    cents: z
      .number()
      .int()
      .openapi({
        description:
          'What goes back: what each backer paid, less the fee Stripe kept, or what they paid ' +
          "while the ledger doesn't know the fee yet.",
      }),
    backers: z.number().int().openapi({ description: 'How many backers it goes to.' }),
  })
  .openapi('RefundsOwed', {
    description:
      'Refunds the project owes its backers in one currency (#99), once its campaign failed ' +
      'after collecting or the project was cancelled: owed until each goes out, a failed one ' +
      'retried.',
  });

const MismatchSchema = z
  .object({
    code: z.enum(MISMATCH_CODES),
    paymentIntentId: z.string(),
    incomeId: z.uuid().nullable(),
    message: z.string(),
  })
  .openapi('Mismatch');

const ReconciliationSchema = z
  .object({
    id: z.uuid(),
    projectId: z.uuid(),
    requestedBy: z.uuid().nullable().openapi({
      description: 'The owner who asked for it; null for the daily sweep.',
    }),
    windowStart: z.iso.datetime(),
    windowEnd: z.iso.datetime(),
    checked: z.number().int().openapi({ description: "The project's payments compared." }),
    recorded: z.number().int().openapi({
      description: 'The ones recorded because the ledger was missing them.',
    }),
    mismatches: z.array(MismatchSchema).openapi({
      description: 'What still differs from Stripe after recording and syncing: up to 100.',
    }),
    createdAt: z.iso.datetime(),
  })
  .openapi('Reconciliation', {
    description:
      "One comparison of the project's ledger with Stripe's payments of the last three days (#39).",
  });

const ProjectParamsSchema = z.object({
  projectId: z.uuid().openapi({ param: { name: 'projectId', in: 'path' } }),
});

const IncomeParamsSchema = ProjectParamsSchema.extend({
  incomeId: z.uuid().openapi({ param: { name: 'incomeId', in: 'path' } }),
});

const RangeQuerySchema = PageQuerySchema.extend({
  from: z.iso.datetime({ offset: true }).optional().openapi({ description: 'At or after.' }),
  to: z.iso.datetime({ offset: true }).optional().openapi({ description: 'Before.' }),
});

const IncomeQuerySchema = RangeQuerySchema.extend({
  kind: z.enum(INCOME_KINDS).optional(),
  sourceKey: z.string().min(1).max(64).optional(),
  refCode: z.string().min(1).max(32).optional().openapi({ example: '7K2M9QXA' }),
});

const listIncome = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/income',
  tags: ['Money'],
  summary: "A project's income",
  description:
    'Every payment into the project, newest first, optionally paid in a time range, of one kind, ' +
    "under one revenue source, or brought by one member's link. Everyone who works in the " +
    'project reads it; only owners see who paid.',
  request: { params: ProjectParamsSchema, query: IncomeQuerySchema },
  responses: {
    200: {
      description: 'A page of income.',
      content: {
        'application/json': {
          schema: z
            .object({ items: z.array(IncomeSchema), nextCursor: z.string().nullable() })
            .openapi('IncomePage'),
        },
      },
    },
    ...problemResponses(400, 401, 403, 404, 422, 429, 502),
  },
});

const getIncome = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/income/{incomeId}',
  tags: ['Money'],
  summary: 'One payment, with its ledger entries',
  description: 'The payment and every ledger entry for it, in the order the money moved.',
  request: { params: IncomeParamsSchema },
  responses: {
    200: {
      description: 'The income and its entries.',
      content: {
        'application/json': {
          schema: z
            .object({ income: IncomeSchema, entries: z.array(LedgerEntrySchema) })
            .openapi('IncomeDetail'),
        },
      },
    },
    ...problemResponses(400, 401, 403, 404, 429, 502),
  },
});

const listLedger = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/ledger',
  tags: ['Money'],
  summary: "A project's ledger and what it holds",
  description:
    "The ledger's entries, newest first, optionally in a time range, with what the project " +
    'holds now: the sum of all its entries, in each currency, and the refunds it still owes ' +
    'its backers (#99).',
  request: { params: ProjectParamsSchema, query: RangeQuerySchema },
  responses: {
    200: {
      description: 'What the project holds, and a page of its ledger.',
      content: {
        'application/json': {
          schema: z
            .object({
              holdings: z.array(HoldingSchema),
              refundsOwed: z.array(RefundsOwedSchema),
              items: z.array(LedgerEntrySchema),
              nextCursor: z.string().nullable(),
            })
            .openapi('LedgerPage'),
        },
      },
    },
    ...problemResponses(400, 401, 403, 404, 422, 429, 502),
  },
});

const reconcile = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/reconciliations',
  tags: ['Money'],
  summary: 'Reconcile the ledger with Stripe',
  description:
    "Owners only. Compares Stripe's payments of the last three days with the ledger, as the " +
    'daily sweep does: payments the ledger is missing are recorded, and what still differs is ' +
    'listed. 409 `stripe_off` when payments are off; 502 when Stripe fails.',
  request: { params: ProjectParamsSchema },
  responses: {
    201: {
      description: 'The reconciliation.',
      content: { 'application/json': { schema: ReconciliationSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 409, 429, 502),
  },
});

const listReconciliations = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/reconciliations',
  tags: ['Money'],
  summary: "A project's reconciliations",
  description: 'Every comparison of the ledger with Stripe, newest first: daily, and on demand.',
  request: { params: ProjectParamsSchema, query: PageQuerySchema },
  responses: {
    200: {
      description: 'A page of reconciliations.',
      content: {
        'application/json': {
          schema: z
            .object({ items: z.array(ReconciliationSchema), nextCursor: z.string().nullable() })
            .openapi('ReconciliationPage'),
        },
      },
    },
    ...problemResponses(400, 401, 403, 404, 422, 429, 502),
  },
});

function toIncome(income: Income): z.infer<typeof IncomeSchema> {
  return {
    ...income,
    settlement: income.settlement === null ? null : { ...income.settlement },
    paidAt: income.paidAt.toISOString(),
    recordedAt: income.recordedAt.toISOString(),
    updatedAt: income.updatedAt.toISOString(),
  };
}

function toEntry(entry: LedgerEntry): z.infer<typeof LedgerEntrySchema> {
  return {
    ...entry,
    occurredAt: entry.occurredAt.toISOString(),
    recordedAt: entry.recordedAt.toISOString(),
  };
}

function toReconciliation(reconciliation: Reconciliation): z.infer<typeof ReconciliationSchema> {
  return {
    ...reconciliation,
    mismatches: reconciliation.mismatches.map((mismatch) => ({ ...mismatch })),
    windowStart: reconciliation.windowStart.toISOString(),
    windowEnd: reconciliation.windowEnd.toISOString(),
    createdAt: reconciliation.createdAt.toISOString(),
  };
}

function time(value: string | undefined): Date | null {
  return value === undefined ? null : new Date(value);
}

const MoneyRangeQuerySchema = z.object({
  from: z.iso
    .datetime({ offset: true })
    .optional()
    .openapi({ description: 'Money that moved at or after this time.' }),
  to: z.iso
    .datetime({ offset: true })
    .optional()
    .openapi({ description: 'Money that moved before this time.' }),
});

const FlowSchema = z
  .object({
    payments: z.int().openapi({ description: "How many payments: one per payer's payment." }),
    grossCents: z.int().openapi({ description: 'What payers paid.' }),
    feeCents: z.int().openapi({
      description: "What Stripe kept: the payments' fees, and those of their refunds and disputes.",
    }),
    refundedCents: z
      .int()
      .openapi({ description: 'What went back to payers, less refunds that failed.' }),
    disputedCents: z
      .int()
      .openapi({ description: 'What disputes took, less what they gave back.' }),
    netCents: z.int().openapi({ description: 'What is left: the gross less all of the above.' }),
  })
  .openapi('MoneyFlow', {
    description: 'Money paid in and what became of it, to the cent the ledger holds.',
  });

const MoneySourceSchema = z
  .object({
    key: z.string(),
    label: z.string().openapi({ description: 'As the terms name it; the key for an unknown one.' }),
    kind: z
      .enum(SOURCE_KINDS)
      .nullable()
      .openapi({
        description:
          "Null for a key no version of the terms names. A `kept` source's money stays with each " +
          'member, where Troupe never sees it: its numbers are only what was paid in through ' +
          'Troupe under it, usually none.',
      }),
  })
  .openapi('MoneySource', {
    description:
      'A source of the terms in force, one only older versions name, or a key income counts ' +
      'under that no version names.',
  });

const MoneyPayoutSchema = z
  .object({
    id: z.uuid(),
    number: z.int(),
    status: z.enum(PAYOUT_STATUSES),
    statementVersion: z.int(),
    heldCents: z
      .int()
      .openapi({ description: 'What its statement pays out, held lines included.' }),
    paidOutCents: z.int().openapi({ description: 'What its lines pay people: all but `held`.' }),
    lines: z.array(StatementLineSchema),
    payees: z.array(PayeeSchema),
    proposedBy: z.uuid().nullable().openapi({ description: 'Null when Troupe proposed it.' }),
    createdAt: z.iso.datetime(),
    approvedAt: z.iso.datetime().nullable(),
    declinedAt: z.iso.datetime().nullable(),
    paidAt: z.iso.datetime().nullable(),
  })
  .openapi('MoneyPayout', {
    description: 'A payout as the money page lists it: `GET …/payouts/{payoutId}` has the rest.',
  });

const MemberMoneySchema = z
  .object({
    userId: z.uuid(),
    // A union, not `.nullable()`, which would make the shared `MemberPay` nullable everywhere.
    pay: z.union([MemberPaySchema, z.null()]).openapi({
      description: 'What the terms in force pay them; null when they are not in them.',
    }),
    earnedCents: z.int().openapi({
      description:
        'Their shares and fixed amounts in paid-out payouts, less what refunds took back since.',
    }),
    costsRepaidCents: z.int().openapi({
      description: 'What payouts repaid them for their shares of costs, less refunds since.',
    }),
    sentCents: z.int().openapi({ description: "What Troupe's transfers sent them." }),
    reversedCents: z
      .int()
      .openapi({ description: 'What came back of those transfers after refunds.' }),
    waitingCents: z.int().openapi({ description: 'Approved for them, and not sent yet.' }),
    owedCents: z.int().openapi({
      description:
        "What they owe the project after a refund Stripe couldn't take back from them: their " +
        'next pay in it comes off it first.',
    }),
    costsPaidCents: z.int().openapi({
      description: "Their shares of costs whose money went to the buyer, the buyer's included.",
    }),
    backers: z.int().openapi({ description: 'The backers their link brought.' }),
    backedCents: z.int().openapi({ description: 'What those backers paid.' }),
    buyers: z.int().openapi({ description: 'The buyers their link brought.' }),
    boughtCents: z.int().openapi({ description: 'What those buyers paid.' }),
  })
  .openapi('MemberMoney', { description: "One person's money in the project, in one currency." });

const SettleUpMonthSchema = z
  .object({
    sourceKey: z.string(),
    month: z.string().openapi({ description: '`YYYY-MM`.', example: '2027-03' }),
    userId: z.uuid().openapi({ description: "Who declared: the source's receiver then." }),
    declarations: z.int().openapi({ description: 'Declarations not cancelled.' }),
    declaredCents: z.int().openapi({ description: 'What they add up to.' }),
    paidCents: z.int().openapi({ description: 'Of it, what was paid in by the end of the range.' }),
  })
  .openapi('SettleUpMonth', {
    description:
      'What the receiver of a settled-up source declared for one month, and what of it they ' +
      'paid in (#100): their declarations made in the range.',
  });

const CurrencyMoneySchema = z
  .object({
    currency: z.enum(SUPPORTED_CURRENCIES),
    income: z
      .object({
        total: FlowSchema,
        byKind: z.object({ pledge: FlowSchema, sale: FlowSchema, settle_up: FlowSchema }),
        bySource: z.array(FlowSchema.extend({ key: z.string() })).openapi({
          description: "Each source in the order of the summary's `sources`.",
        }),
      })
      .openapi('IncomeMoney'),
    backing: z
      .object({
        backers: z.int(),
        pledgedCents: z.int().openapi({
          description: 'What standing pledges add up to now, those collected included.',
        }),
      })
      .nullable()
      .openapi({ description: 'The campaign, now; null without one in this currency.' }),
    costs: z
      .object({
        approved: z.int().openapi({ description: 'Costs everyone approved that go ahead.' }),
        approvedCents: z.int(),
        paidIn: FlowSchema.openapi({ description: "Members' shares paid in through Troupe." }),
        releasedCents: z.int().openapi({ description: "What went to the costs' buyers." }),
        repaidCents: z
          .int()
          .openapi({ description: 'What payouts sent people to repay their shares of costs.' }),
        heldCents: z.int().openapi({
          description: 'Cost money held now: paid in, not released or refunded yet.',
        }),
      })
      .openapi('CostMoney'),
    held: z
      .object({
        totalCents: z.int().openapi({ description: 'Everything the project holds now.' }),
        costsCents: z.int().openapi({ description: 'Of which, cost money.' }),
        waitingCents: z
          .int()
          .openapi({ description: 'Of which, approved transfers not sent yet.' }),
        toPayOutCents: z
          .int()
          .openapi({ description: 'Of which, what the next payout would pay out.' }),
      })
      .openapi('HeldMoney'),
    paidOutCents: z.int().openapi({
      description:
        "What payouts paid out of shares and fixed amounts, less refunds since: members' " +
        '`earnedCents` add up to it.',
    }),
    payouts: z.array(MoneyPayoutSchema).openapi({ description: 'Newest first.' }),
    preview: z.union([StatementSchema, z.null()]).openapi({
      description:
        'What a payout would pay now, worked out as Troupe proposes one; null with nothing to ' +
        'pay out, or while a payout waits for approval, which `payouts` has. Paying it still ' +
        "needs everyone's approval.",
    }),
    members: z.array(MemberMoneySchema).openapi({
      description:
        'Everyone who works in the project, in the order they joined, then anyone else money ' +
        'moved for, such as someone who left.',
    }),
    settleUps: z.array(SettleUpMonthSchema).openapi({
      description:
        "Each settled-up source's months, in the order of `sources`, each oldest first: what " +
        'was declared and paid in. Cancelled declarations count nowhere.',
    }),
  })
  .openapi('CurrencyMoney');

const MoneySummarySchema = z
  .object({
    projectId: z.uuid(),
    from: z.iso.datetime().nullable(),
    to: z.iso.datetime().nullable(),
    sources: z.array(MoneySourceSchema),
    currencies: z.array(CurrencyMoneySchema).openapi({
      description: "The terms' currency first, then any other money moved in.",
    }),
    people: z
      .array(
        z.object({
          userId: z.uuid(),
          displayName: z.string(),
          handle: z.string().nullable(),
        }),
      )
      .openapi({ description: 'Everyone the page names.' }),
  })
  .openapi('MoneySummary');

const OwnMoneySchema = z
  .object({
    currency: z.enum(SUPPORTED_CURRENCIES),
    earnedCents: z.int(),
    costsRepaidCents: z.int(),
    sentCents: z.int(),
    reversedCents: z.int(),
    waitingCents: z.int(),
    owedCents: z.int(),
  })
  .openapi('OwnMoney', {
    description: 'Your own money, in one currency, as `MemberMoney` has it.',
  });

const EarningsSchema = z
  .object({
    totals: z.array(OwnMoneySchema).openapi({ description: 'In all, by currency.' }),
    projects: z.array(
      z.object({
        project: z.object({ id: z.uuid(), title: z.string() }),
        money: z.array(OwnMoneySchema),
      }),
    ),
  })
  .openapi('Earnings');

const RANGE_DESCRIPTION =
  '`from` and `to` narrow what moved money: income, fees, refunds and disputes, shares of costs ' +
  'paid in and released, transfers sent and reversed, payouts approved and refunds taken back ' +
  "of them, and payouts listed by when they were proposed. What's held, owed and pledged, and " +
  'the next payout, are as they stand now.';

const getMoney = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/money',
  tags: ['Money'],
  summary: "A project's money page",
  description:
    "What came in from each source, what the project's costs took, what each member has " +
    'earned, what was sent and what is still held, and what the next payout would pay, worked ' +
    'out from the ledger when read (#41). Everyone who works in the project sees the same ' +
    'numbers, and none names a backer or a buyer. ' +
    RANGE_DESCRIPTION,
  request: { params: ProjectParamsSchema, query: MoneyRangeQuerySchema },
  responses: {
    200: {
      description: "The project's money, by currency.",
      content: { 'application/json': { schema: MoneySummarySchema } },
    },
    ...problemResponses(400, 401, 403, 404, 422, 429),
  },
});

const getMoneyCsv = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/money.csv',
  tags: ['Money'],
  summary: "A project's money page as a CSV file",
  description:
    'The money page, a row per figure: `currency,section,item,person,handle,metric,value`, ' +
    'amounts in units of their currency, such as `1030.00`. Any text that starts with `=`, ' +
    '`+`, `-`, `@`, a tab or a carriage return has an apostrophe in front, so a spreadsheet ' +
    'never runs it as a formula. ' +
    RANGE_DESCRIPTION,
  request: { params: ProjectParamsSchema, query: MoneyRangeQuerySchema },
  responses: {
    200: {
      description: 'The CSV file, as an attachment.',
      content: { 'text/csv': { schema: z.string() } },
    },
    ...problemResponses(400, 401, 403, 404, 422, 429),
  },
});

const getEarnings = createRoute({
  method: 'get',
  path: '/api/v1/me/earnings',
  tags: ['Money'],
  summary: 'Your earnings',
  description:
    'Your own money in every project whose payouts paid you, those you left included, and in ' +
    "all, by currency, as each project's money page has it. Never for an agent.",
  responses: {
    200: {
      description: 'Your earnings.',
      content: { 'application/json': { schema: EarningsSchema } },
    },
    ...problemResponses(401, 403, 429),
  },
});

function moneyRange(query: { readonly from?: string; readonly to?: string }): MoneyRange {
  return { from: time(query.from), to: time(query.to) };
}

function toFlow(flow: Flow): z.infer<typeof FlowSchema> {
  return {
    payments: flow.payments,
    grossCents: flow.grossCents,
    feeCents: flow.feeCents,
    refundedCents: flow.refundedCents,
    disputedCents: flow.disputedCents,
    netCents: flow.netCents,
  };
}

function toCurrencyMoney(money: CurrencyMoney): z.infer<typeof CurrencyMoneySchema> {
  const { income, costs, held } = money;
  return {
    currency: money.currency,
    income: {
      total: toFlow(income.total),
      byKind: {
        pledge: toFlow(income.byKind.pledge),
        sale: toFlow(income.byKind.sale),
        settle_up: toFlow(income.byKind.settle_up),
      },
      bySource: income.bySource.map((source) => ({ key: source.key, ...toFlow(source) })),
    },
    backing:
      money.backing === null
        ? null
        : { backers: money.backing.backers, pledgedCents: money.backing.pledgedCents },
    costs: {
      approved: costs.approved,
      approvedCents: costs.approvedCents,
      paidIn: toFlow(costs.paidIn),
      releasedCents: costs.releasedCents,
      repaidCents: costs.repaidCents,
      heldCents: costs.heldCents,
    },
    held: {
      totalCents: held.totalCents,
      costsCents: held.costsCents,
      waitingCents: held.waitingCents,
      toPayOutCents: held.toPayOutCents,
    },
    paidOutCents: money.paidOutCents,
    payouts: money.payouts.map((payout) => ({
      id: payout.id,
      number: payout.number,
      status: payout.status,
      statementVersion: payout.statementVersion,
      heldCents: payout.statement.heldCents,
      paidOutCents: paidOutOf(payout.statement),
      lines: payout.statement.lines.map(toLine),
      payees: payout.statement.payees.map(toPayee),
      proposedBy: payout.proposedBy,
      createdAt: payout.createdAt.toISOString(),
      approvedAt: payout.approvedAt?.toISOString() ?? null,
      declinedAt: payout.declinedAt?.toISOString() ?? null,
      paidAt: payout.paidAt?.toISOString() ?? null,
    })),
    preview: money.preview === null ? null : toStatement(money.preview),
    members: money.members.map((member) => ({
      userId: member.userId,
      pay: member.pay === null ? null : { ...member.pay },
      earnedCents: member.earnedCents,
      costsRepaidCents: member.costsRepaidCents,
      sentCents: member.sentCents,
      reversedCents: member.reversedCents,
      waitingCents: member.waitingCents,
      owedCents: member.owedCents,
      costsPaidCents: member.costsPaidCents,
      backers: member.backers,
      backedCents: member.backedCents,
      buyers: member.buyers,
      boughtCents: member.boughtCents,
    })),
    settleUps: money.settleUps.map((settled) => ({ ...settled })),
  };
}

export function toMoneySummary(page: MoneyPage): z.infer<typeof MoneySummarySchema> {
  return {
    projectId: page.projectId,
    from: page.range.from?.toISOString() ?? null,
    to: page.range.to?.toISOString() ?? null,
    sources: page.sources.map(({ key, label, kind }) => ({ key, label, kind })),
    currencies: page.currencies.map(toCurrencyMoney),
    people: [...page.people.values()].map(({ id, displayName, handle }) => ({
      userId: id,
      displayName,
      handle,
    })),
  };
}

function toOwnMoney(money: OwnMoney): z.infer<typeof OwnMoneySchema> {
  return {
    currency: money.currency,
    earnedCents: money.earnedCents,
    costsRepaidCents: money.costsRepaidCents,
    sentCents: money.sentCents,
    reversedCents: money.reversedCents,
    waitingCents: money.waitingCents,
    owedCents: money.owedCents,
  };
}

function toEarnings(earnings: Earnings): z.infer<typeof EarningsSchema> {
  return {
    totals: earnings.totals.map(toOwnMoney),
    projects: earnings.projects.map(({ project, money }) => ({
      project: { id: project.id, title: project.title },
      money: money.map(toOwnMoney),
    })),
  };
}

export function registerMoneyRoutes(
  app: OpenAPIHono<AppEnv>,
  ledger: LedgerService,
  reconciliations: ReconciliationService,
  money: MoneyService,
): void {
  app.openapi(getMoney, async (c) => {
    const { projectId } = c.req.valid('param');
    const page = await money.summary(actorOf(c), projectId, moneyRange(c.req.valid('query')));
    return c.json(toMoneySummary(page), 200);
  });

  app.openapi(getMoneyCsv, async (c) => {
    const { projectId } = c.req.valid('param');
    const csv = await money.csv(actorOf(c), projectId, moneyRange(c.req.valid('query')));
    return c.body(csv, 200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="troupe-money-${projectId}.csv"`,
      'Cache-Control': 'private, no-store',
    });
  });

  app.openapi(getEarnings, async (c) => {
    return c.json(toEarnings(await money.earnings(actorOf(c))), 200);
  });

  app.openapi(listIncome, async (c) => {
    const { projectId } = c.req.valid('param');
    const query = c.req.valid('query');
    const page = await ledger.listIncome(actorOf(c), projectId, {
      ...query,
      from: time(query.from),
      to: time(query.to),
    });
    return c.json({ items: page.items.map(toIncome), nextCursor: page.nextCursor }, 200);
  });

  app.openapi(getIncome, async (c) => {
    const { projectId, incomeId } = c.req.valid('param');
    const detail = await ledger.getIncome(actorOf(c), projectId, incomeId);
    return c.json({ income: toIncome(detail.income), entries: detail.entries.map(toEntry) }, 200);
  });

  app.openapi(listLedger, async (c) => {
    const { projectId } = c.req.valid('param');
    const query = c.req.valid('query');
    const view = await ledger.listLedger(actorOf(c), projectId, {
      ...query,
      from: time(query.from),
      to: time(query.to),
    });
    return c.json(
      {
        holdings: view.holdings.map((holding) => ({ ...holding })),
        refundsOwed: view.refundsOwed.map((owed) => ({ ...owed })),
        items: view.page.items.map(toEntry),
        nextCursor: view.page.nextCursor,
      },
      200,
    );
  });

  app.openapi(reconcile, async (c) => {
    const { projectId } = c.req.valid('param');
    const reconciliation = await reconciliations.reconcile(actorOf(c), projectId);
    return c.json(toReconciliation(reconciliation), 201);
  });

  app.openapi(listReconciliations, async (c) => {
    const { projectId } = c.req.valid('param');
    const page = await reconciliations.list(actorOf(c), projectId, c.req.valid('query'));
    return c.json({ items: page.items.map(toReconciliation), nextCursor: page.nextCursor }, 200);
  });
}
