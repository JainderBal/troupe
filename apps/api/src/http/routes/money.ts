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
import type { LedgerService } from '../../services/ledger.js';
import type { ReconciliationService } from '../../services/reconciliations.js';
import { actorOf } from '../middleware/authentication.js';
import { PageQuerySchema, problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';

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
      .openapi({ description: 'The pledge, sale or settle-up it pays for.' }),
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

export function registerMoneyRoutes(
  app: OpenAPIHono<AppEnv>,
  ledger: LedgerService,
  reconciliations: ReconciliationService,
): void {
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
