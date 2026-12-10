import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import { SUPPORTED_CURRENCIES } from '../../domain/money.js';
import {
  MAX_PAYOUT_COMMENT_LENGTH,
  PAYOUT_STATUSES,
  type Payee,
  type Statement,
  type StatementLine,
  TRANSFER_STATUSES,
} from '../../domain/payouts.js';
import type { MyTransferView, PayoutService, PayoutView } from '../../services/payouts.js';
import { actorOf } from '../middleware/authentication.js';
import { PageQuerySchema, problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';

const BY_HAND =
  'By hand in the web app only: Claude Code gets 403 `agent_not_allowed` here, as for every ' +
  'answer to a payout.';

export const StatementLineSchema = z
  .discriminatedUnion('kind', [
    z.object({
      kind: z.literal('cost_repaid'),
      userId: z.uuid(),
      costId: z.uuid(),
      cents: z.int(),
    }),
    z.object({ kind: z.literal('fixed'), userId: z.uuid(), cents: z.int() }),
    z.object({
      kind: z.literal('share'),
      userId: z.uuid(),
      agreementVersion: z.int(),
      cents: z.int(),
    }),
    z.object({ kind: z.literal('held'), agreementVersion: z.int(), cents: z.int() }),
  ])
  .openapi('StatementLine', {
    description:
      'Where some of the money goes, in the order the terms pay it: `cost_repaid`, what a member ' +
      'paid of an approved cost, when the terms repay costs first; `fixed`, a fixed amount, as ' +
      "far as it is earned and not paid already; `share`, a member's share of what is left, by " +
      'the agreement version the income was paid under, as far as their approved work earned ' +
      "it; and `held`, what nobody earned yet, which stays for a later payout. Stripe's fees " +
      'were taken from each payment already.',
  });

const IncomePartSchema = z
  .object({
    incomeId: z.uuid(),
    agreementVersion: z
      .int()
      .nullable()
      .openapi({ description: 'The agreement in force when it was paid; null when none was.' }),
    cents: z.int().openapi({ description: 'What this payout pays out of it.' }),
  })
  .openapi('StatementIncome');

export const PayeeSchema = z
  .object({
    userId: z.uuid(),
    grossCents: z.int().openapi({ description: 'Everything their lines give them.' }),
    recoveredCents: z.int().openapi({
      description:
        'What it keeps back of what they owe the project, after a refund took back more than ' +
        'Stripe could reverse of an earlier transfer.',
    }),
    transferCents: z.int().openapi({ description: 'What their transfer sends.' }),
    costRepaidCents: z
      .int()
      .openapi({ description: 'Of the transfer, what repays them for costs they paid.' }),
  })
  .openapi('Payee');

export const StatementSchema = z
  .object({
    currency: z.enum(SUPPORTED_CURRENCIES),
    heldCents: z.int().openapi({
      description:
        'What the project holds for paying out in this currency, after fees, refunds and what ' +
        'earlier payouts sent: its lines add up to it exactly.',
    }),
    income: z.array(IncomePartSchema).openapi({
      description: 'The income it pays out, oldest first; what `held` lines keep is not in it.',
    }),
    lines: z.array(StatementLineSchema),
    payees: z.array(PayeeSchema).openapi({ description: 'What each person gets, in all.' }),
  })
  .openapi('Statement');

const PayoutApprovalSchema = z
  .object({ userId: z.uuid(), at: z.iso.datetime() })
  .openapi('PayoutApproval');

const TransferSummarySchema = z
  .object({
    id: z.uuid(),
    userId: z.uuid(),
    amountCents: z.int(),
    status: z.enum(TRANSFER_STATUSES),
    sentAt: z.iso.datetime().nullable(),
  })
  .openapi('PayoutTransfer');

const TRANSFER_STATUS_DESCRIPTION =
  "`held` while its member's payout account can't receive money yet: it goes once it can; " +
  '`pending` until Troupe sends it; `sent`; `failed` when Stripe refused it, and Troupe tries ' +
  'again; `reversed` or `partially_reversed` once a refund took back all or part of it.';

const PayoutSchema = z
  .object({
    id: z.uuid(),
    projectId: z.uuid(),
    number: z.int().openapi({ description: '1, 2, 3, … within the project.' }),
    currency: z.enum(SUPPORTED_CURRENCIES),
    status: z.enum(PAYOUT_STATUSES).openapi({
      description:
        '`proposed` while everyone who works in the project approves its statement; `declined` ' +
        'by one of them; `approved` once all of them approved the same version, when Troupe ' +
        'makes the transfers; `paying` while some of them are still to go; `paid` once every one ' +
        'went.',
    }),
    statementVersion: z.int().openapi({
      description:
        '1, then one more each time what the project holds or owes changed before the last ' +
        'approval: approvals start again with each.',
    }),
    statement: StatementSchema,
    proposedBy: z
      .uuid()
      .nullable()
      .openapi({ description: 'The owner who proposed it; null when Troupe did at completion.' }),
    approvals: z.array(PayoutApprovalSchema).openapi({
      description: 'Who approved the current version, in the order they did.',
    }),
    awaiting: z.array(z.uuid()).openapi({
      description: 'Who has yet to approve the current version; empty once it was decided.',
    }),
    declinedBy: z.uuid().nullable(),
    comment: z
      .string()
      .nullable()
      .openapi({ description: 'Why it was declined, as they wrote it.' }),
    transfers: z.array(TransferSummarySchema).openapi({
      description: `One per member it pays, once approved. ${TRANSFER_STATUS_DESCRIPTION}`,
    }),
    approvedAt: z.iso.datetime().nullable(),
    declinedAt: z.iso.datetime().nullable(),
    paidAt: z.iso.datetime().nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .openapi('Payout', {
    description:
      "Paying everyone's cut (#40): what the project holds, and where each cent goes by the " +
      'terms everyone agreed. No money moves until everyone who works in the project approved ' +
      'the same statement version, by hand.',
  });

const PayoutPageSchema = z
  .object({ items: z.array(PayoutSchema), nextCursor: z.string().nullable() })
  .openapi('PayoutPage');

const MyTransferSchema = z
  .object({
    id: z.uuid(),
    projectId: z.uuid(),
    projectTitle: z.string(),
    payoutId: z.uuid(),
    amountCents: z.int().openapi({ description: 'What it sends you, in cents.' }),
    costRepaidCents: z
      .int()
      .openapi({ description: 'Of it, what repays you for costs you paid (#44).' }),
    currency: z.enum(SUPPORTED_CURRENCIES),
    status: z.enum(TRANSFER_STATUSES).openapi({ description: TRANSFER_STATUS_DESCRIPTION }),
    reversedCents: z
      .int()
      .openapi({ description: 'What a refund took back of it since it was sent.' }),
    sentAt: z.iso.datetime().nullable(),
    createdAt: z.iso.datetime().openapi({ description: 'When everyone approved the payout.' }),
  })
  .openapi('Transfer', {
    description: 'Money Troupe sends you from a payout, to your payout account (#37).',
  });

const MyTransferPageSchema = z
  .object({ items: z.array(MyTransferSchema), nextCursor: z.string().nullable() })
  .openapi('TransferPage');

const PayoutProposalSchema = z
  .strictObject({
    currency: z.enum(SUPPORTED_CURRENCIES).optional().openapi({
      description: "What it pays out in: the terms' currency if left out.",
    }),
  })
  .openapi('PayoutProposal');

const versionField = z.int().openapi({
  description:
    'The statement version you answer, as you read it: 409 `payout_statement_superseded` when ' +
    'it changed meanwhile, with the version to read again.',
});

const PayoutApprovalInputSchema = z
  .strictObject({ statementVersion: versionField })
  .openapi('PayoutApprovalInput');

const PayoutDeclineSchema = z
  .strictObject({
    statementVersion: versionField,
    comment: z.string().openapi({
      description: `Why, for everyone in the project: 1 to ${String(MAX_PAYOUT_COMMENT_LENGTH)} characters.`,
      example: "My second part was approved after this was proposed: it isn't in the statement.",
    }),
  })
  .openapi('PayoutDecline');

const ProjectParamsSchema = z.object({
  projectId: z.uuid().openapi({ param: { name: 'projectId', in: 'path' } }),
});

const PayoutParamsSchema = ProjectParamsSchema.extend({
  payoutId: z.uuid().openapi({ param: { name: 'payoutId', in: 'path' } }),
});

const PATH = '/api/v1/projects/{projectId}/payouts';

const payoutResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: PayoutSchema } },
});

const jsonBody = <T extends z.ZodType>(schema: T) => ({
  required: true,
  content: { 'application/json': { schema } },
});

const WRITE_PROBLEMS = problemResponses(400, 401, 403, 404, 409, 422, 429);

const listPayouts = createRoute({
  method: 'get',
  path: PATH,
  tags: ['Payouts'],
  summary: "A project's payouts",
  description: 'Newest first, for everyone who works in the project.',
  request: { params: ProjectParamsSchema, query: PageQuerySchema },
  responses: {
    200: {
      description: 'A page of payouts.',
      content: { 'application/json': { schema: PayoutPageSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 422, 429),
  },
});

const getPayout = createRoute({
  method: 'get',
  path: `${PATH}/{payoutId}`,
  tags: ['Payouts'],
  summary: 'A payout, line by line',
  description: 'For everyone who works in the project. 404 `payout_not_found` for none by that id.',
  request: { params: PayoutParamsSchema },
  responses: {
    200: payoutResponse('The payout.'),
    ...problemResponses(400, 401, 403, 404, 429),
  },
});

const proposePayout = createRoute({
  method: 'post',
  path: PATH,
  tags: ['Payouts'],
  summary: 'Propose a payout of what the project holds',
  description:
    'Owners only, once the project is done (409 `project_not_done`), with one payout open at a ' +
    'time in each currency (409 `payout_open`): 409 `nothing_to_pay_out` when the project holds ' +
    'nothing. Troupe proposes the first itself as the project is completed. It goes to everyone ' +
    `who works in the project to approve. ${BY_HAND}`,
  request: { params: ProjectParamsSchema, body: jsonBody(PayoutProposalSchema) },
  responses: {
    201: payoutResponse('The proposed payout.'),
    ...WRITE_PROBLEMS,
  },
});

const approvePayout = createRoute({
  method: 'post',
  path: `${PATH}/{payoutId}/approve`,
  tags: ['Payouts'],
  summary: 'Approve a payout',
  description:
    'Anyone who works in the project, approving the statement version they read, while the ' +
    'payout is proposed (409 `payout_not_open`). Troupe works the statement out again first: if ' +
    'what the project holds or owes changed, the new version goes to everyone and this is 409 ' +
    '`payout_statement_superseded`. The last approval approves it, and Troupe sends each ' +
    `member their transfer. Approving again changes nothing. ${BY_HAND}`,
  request: { params: PayoutParamsSchema, body: jsonBody(PayoutApprovalInputSchema) },
  responses: {
    200: payoutResponse('The payout: `approved`, `paying` or `paid` once yours was the last.'),
    ...WRITE_PROBLEMS,
  },
});

const declinePayout = createRoute({
  method: 'post',
  path: `${PATH}/{payoutId}/decline`,
  tags: ['Payouts'],
  summary: 'Decline a payout',
  description:
    'Anyone who works in the project, declining the statement version they read, with why, ' +
    'while the payout is proposed (409 `payout_not_open`), even after approving it: one decline ' +
    `ends it, and an owner proposes another once it's sorted out. ${BY_HAND}`,
  request: { params: PayoutParamsSchema, body: jsonBody(PayoutDeclineSchema) },
  responses: {
    200: payoutResponse('The declined payout.'),
    ...WRITE_PROBLEMS,
  },
});

const myTransfers = createRoute({
  method: 'get',
  path: '/api/v1/me/transfers',
  tags: ['Payouts'],
  summary: 'Your transfers',
  description: 'What payouts sent you, newest first, across your projects. Never for an agent.',
  request: { query: PageQuerySchema },
  responses: {
    200: {
      description: 'A page of your transfers.',
      content: { 'application/json': { schema: MyTransferPageSchema } },
    },
    ...problemResponses(400, 401, 403, 422, 429),
  },
});

function iso(at: Date | null): string | null {
  return at?.toISOString() ?? null;
}

export function toLine(line: StatementLine): z.infer<typeof StatementLineSchema> {
  switch (line.kind) {
    case 'cost_repaid':
      return { kind: line.kind, userId: line.userId, costId: line.costId, cents: line.cents };
    case 'fixed':
      return { kind: line.kind, userId: line.userId, cents: line.cents };
    case 'share':
      return {
        kind: line.kind,
        userId: line.userId,
        agreementVersion: line.agreementVersion,
        cents: line.cents,
      };
    case 'held':
      return { kind: line.kind, agreementVersion: line.agreementVersion, cents: line.cents };
  }
}

export function toPayee(payee: Payee): z.infer<typeof PayeeSchema> {
  return {
    userId: payee.userId,
    grossCents: payee.grossCents,
    recoveredCents: payee.recoveredCents,
    transferCents: payee.transferCents,
    costRepaidCents: payee.costRepaidCents,
  };
}

export function toStatement(statement: Statement): z.infer<typeof StatementSchema> {
  return {
    currency: statement.currency,
    heldCents: statement.heldCents,
    income: statement.income.map(({ incomeId, agreementVersion, cents }) => ({
      incomeId,
      agreementVersion,
      cents,
    })),
    lines: statement.lines.map(toLine),
    payees: statement.payees.map(toPayee),
  };
}

function toPayout({ payout, awaiting, transfers }: PayoutView): z.infer<typeof PayoutSchema> {
  const { statement } = payout;
  return {
    id: payout.id,
    projectId: payout.projectId,
    number: payout.number,
    currency: payout.currency,
    status: payout.status,
    statementVersion: payout.statementVersion,
    statement: toStatement(statement),
    proposedBy: payout.proposedBy,
    approvals: payout.approvals.map(({ userId, at }) => ({ userId, at: at.toISOString() })),
    awaiting: [...awaiting],
    declinedBy: payout.declinedBy,
    comment: payout.comment,
    transfers: transfers.map(({ id, userId, amountCents, status, sentAt }) => ({
      id,
      userId,
      amountCents,
      status,
      sentAt: iso(sentAt),
    })),
    approvedAt: iso(payout.approvedAt),
    declinedAt: iso(payout.declinedAt),
    paidAt: iso(payout.paidAt),
    createdAt: payout.createdAt.toISOString(),
    updatedAt: payout.updatedAt.toISOString(),
  };
}

function toMyTransfer({ transfer, project }: MyTransferView): z.infer<typeof MyTransferSchema> {
  return {
    id: transfer.id,
    projectId: project.id,
    projectTitle: project.title,
    payoutId: transfer.payoutId,
    amountCents: transfer.amountCents,
    costRepaidCents: transfer.costRepaidCents,
    currency: transfer.currency,
    status: transfer.status,
    reversedCents: transfer.reversedCents,
    sentAt: iso(transfer.sentAt),
    createdAt: transfer.createdAt.toISOString(),
  };
}

/**
 * Payouts (#40): proposed once the project is done, approved by everyone by hand, then sent to
 * each member's payout account; and each member's own transfers.
 */
export function registerPayoutRoutes(app: OpenAPIHono<AppEnv>, payouts: PayoutService): void {
  app.openapi(listPayouts, async (c) => {
    const page = await payouts.list(
      actorOf(c),
      c.req.valid('param').projectId,
      c.req.valid('query'),
    );
    return c.json({ items: page.items.map(toPayout), nextCursor: page.nextCursor }, 200);
  });

  app.openapi(getPayout, async (c) => {
    const { projectId, payoutId } = c.req.valid('param');
    return c.json(toPayout(await payouts.get(actorOf(c), projectId, payoutId)), 200);
  });

  app.openapi(proposePayout, async (c) => {
    const { projectId } = c.req.valid('param');
    const { currency } = c.req.valid('json');
    const view = await payouts.propose(
      actorOf(c),
      projectId,
      currency === undefined ? {} : { currency },
    );
    return c.json(toPayout(view), 201);
  });

  app.openapi(approvePayout, async (c) => {
    const { projectId, payoutId } = c.req.valid('param');
    const view = await payouts.approve(actorOf(c), projectId, payoutId, c.req.valid('json'));
    return c.json(toPayout(view), 200);
  });

  app.openapi(declinePayout, async (c) => {
    const { projectId, payoutId } = c.req.valid('param');
    const view = await payouts.decline(actorOf(c), projectId, payoutId, c.req.valid('json'));
    return c.json(toPayout(view), 200);
  });

  app.openapi(myTransfers, async (c) => {
    const page = await payouts.myTransfers(actorOf(c), c.req.valid('query'));
    return c.json({ items: page.items.map(toMyTransfer), nextCursor: page.nextCursor }, 200);
  });
}
