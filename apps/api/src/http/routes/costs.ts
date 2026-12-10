import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import { COST_RULES, type CostChange } from '../../domain/cost-changes.js';
import {
  COST_LAPSE_REASONS,
  COST_STATUSES,
  type CostShareInput,
  MAX_COST_PURPOSE_LENGTH,
  MAX_COST_REASON_LENGTH,
  MAX_COST_RECEIPT_NOTE_LENGTH,
} from '../../domain/costs.js';
import { ACTOR_CHANNELS } from '../../domain/users.js';
import { MAX_MEMBERS } from '../../domain/invitations.js';
import { SUPPORTED_CURRENCIES } from '../../domain/money.js';
import { TOTAL_BPS } from '../../domain/split.js';
import { CONTRIBUTION_STATUSES } from '../../domain/contributions.js';
import type { CostDetailView, CostService, CostView } from '../../services/costs.js';
import { actorOf } from '../middleware/authentication.js';
import { PageQuerySchema, problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';

const BY_HAND =
  'By hand in the web app only: Claude Code gets 403 `agent_not_allowed` here, as for every ' +
  'change to a cost.';

const CostShareSchema = z
  .object({
    userId: z.uuid(),
    amountCents: z.number().int().openapi({ description: 'What they pay, in cents: 0 or more.' }),
  })
  .openapi('CostShare');

const CostApprovalSchema = z
  .object({
    userId: z.uuid(),
    at: z.iso.datetime(),
  })
  .openapi('CostApproval');

const CostReceiptSchema = z
  .object({
    assetId: z
      .uuid()
      .nullable()
      .openapi({
        description:
          "The receipt: one of the project's files or links. Null when the cost needs none and " +
          'its buyer showed none, or once the file is deleted.',
      }),
    spentCents: z.number().int().openapi({
      description: "What the buyer says they spent, in cents of the cost's currency.",
    }),
    note: z.string().nullable().openapi({ description: 'What the buyer wrote with it.' }),
    at: z.iso.datetime(),
  })
  .openapi('CostReceipt', {
    description: 'What the buyer showed they spent of the money released to them (#44).',
  });

const CostSchema = z
  .object({
    id: z.uuid(),
    projectId: z.uuid(),
    taskId: z
      .uuid()
      .nullable()
      .openapi({ description: 'The task whose work it pays for; null once that task is deleted.' }),
    proposedBy: z.uuid().openapi({ description: 'Whoever created the task, who proposed it.' }),
    purpose: z.string().openapi({ description: 'What the money is for.' }),
    totalCents: z.number().int(),
    currency: z
      .enum(SUPPORTED_CURRENCIES)
      .openapi({ description: 'The currency of the agreement in force when it was proposed.' }),
    deadline: z.iso.datetime().openapi({ description: 'By when every share is to be paid.' }),
    buyerId: z.uuid().openapi({
      description: 'The member who pays the vendor, and receives what the others paid.',
    }),
    receiptRequired: z
      .boolean()
      .openapi({ description: 'Whether the buyer shows a receipt once the money is released.' }),
    shares: z.array(CostShareSchema).openapi({
      description:
        'One for each owner and member, in the order they joined, adding up to the total: zero ' +
        'for anyone who pays none of it.',
    }),
    version: z.number().int().openapi({
      description: '1, then one more with each counter-offer. Approving names it.',
    }),
    versionBy: z.uuid().openapi({ description: 'Who proposed this version.' }),
    approvals: z.array(CostApprovalSchema).openapi({
      description: 'Who approved this version, in order: whoever proposed it first.',
    }),
    awaiting: z.array(z.uuid()).openapi({
      description: 'Who has yet to approve this version; empty once the cost is no longer open.',
    }),
    status: z.enum(COST_STATUSES).openapi({
      description:
        '`open` while everyone with a share decides; `approved` once all of them approved the ' +
        'same version, after which it stays as it is; `funding` once Troupe asked each of them ' +
        'but its buyer for their share (#43); `funded` once every share is paid; `released` ' +
        "once Troupe sent what they paid, less Stripe's fees, to its buyer (#44); `completed` " +
        'once the buyer showed what they spent. `declined` by one of them; `cancelled` by ' +
        'whoever proposed it, an owner, or Troupe when the team changed, the project ended, its ' +
        "deadline passed before everyone paid, or its buyer couldn't be paid in time; then " +
        "`refunding` while Troupe gives back what members paid, less Stripe's fees, and " +
        '`refunded` once it has.',
    }),
    decidedBy: z
      .uuid()
      .nullable()
      .openapi({
        description:
          'Who ended it: the last to approve, whoever declined, or whoever cancelled it. Null ' +
          'while open, and when Troupe cancelled it.',
      }),
    decidedAt: z.iso.datetime().nullable(),
    reason: z
      .string()
      .nullable()
      .openapi({ description: 'Why it was declined or cancelled, as they wrote it.' }),
    lapseReason: z
      .enum(COST_LAPSE_REASONS)
      .nullable()
      .openapi({
        description:
          'Why Troupe cancelled it: someone joined or left the work, or the project was ' +
          'completed while it was open, or cancelled; its deadline passed before everyone paid; ' +
          "or its buyer's payout account couldn't receive the money in time (#44).",
      }),
    fundedAt: z.iso.datetime().nullable().openapi({
      description: 'When the last share was paid, or when it was approved with none to pay.',
    }),
    releaseHeldAt: z.iso
      .datetime()
      .nullable()
      .openapi({
        description:
          "When Troupe first held the money for its buyer, whose payout account couldn't receive " +
          'it yet: it is cancelled unless the account can a week after funding, or by the ' +
          'deadline if later.',
      }),
    releasedAt: z.iso.datetime().nullable().openapi({
      description: "When Troupe released the money to its buyer: it can't be cancelled after.",
    }),
    receipt: CostReceiptSchema.nullable().openapi({
      description: 'Once completed: what the buyer showed they spent.',
    }),
    receiptRemindedAt: z.iso
      .datetime()
      .nullable()
      .openapi({
        description:
          "When everyone heard that its buyer hadn't shown what they spent, 14 days after the " +
          'release: once only.',
      }),
    refundedAt: z.iso.datetime().nullable().openapi({
      description: 'When everything members paid for it was given back.',
    }),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .openapi('Cost', {
    description:
      "A shared cost (#42): what a task's work costs, and what each owner and member pays of it. " +
      'Members pay it, never backers.',
  });

const CostContributionSchema = z
  .object({
    userId: z.uuid(),
    amountCents: z.number().int().openapi({ description: 'What they were asked for, in cents.' }),
    status: z.enum(CONTRIBUTION_STATUSES).openapi({
      description:
        '`requested` until they pay it; `paid`; `cancelled` when the cost ended before they ' +
        "paid; `refunded` once what they paid went back to them, less Stripe's fee.",
    }),
    paidAt: z.iso.datetime().nullable(),
    releasedAt: z.iso.datetime().nullable().openapi({
      description: "When what they paid, less Stripe's fee, went to the cost's buyer (#44).",
    }),
    refundedAt: z.iso.datetime().nullable().openapi({
      description: "When what they paid, less Stripe's fee, went back to them (#44).",
    }),
  })
  .openapi('CostContribution', {
    description: 'Who was asked for their share, and whether they paid it: never how they paid.',
  });

const CostDetailSchema = CostSchema.extend({
  contributions: z.array(CostContributionSchema).openapi({
    description:
      'Once everyone approved it, what each member with a share was asked for, in join order: ' +
      'everyone but its buyer, who pays the vendor. Empty before.',
  }),
}).openapi('CostDetail');

const CostPageSchema = z
  .object({ items: z.array(CostSchema), nextCursor: z.string().nullable() })
  .openapi('CostPage');

const CostShareInputSchema = z
  .strictObject({
    userId: z.uuid().openapi({ description: 'An owner or member of the project.' }),
    amountCents: z.number().int().optional().openapi({
      description: 'What they pay, in cents: 0 or more. Give this, or `bps`, for every share.',
      example: 2_500,
    }),
    bps: z
      .number()
      .int()
      .optional()
      .openapi({
        description:
          `Their part of the total, in basis points: 0 to ${TOTAL_BPS}. Troupe turns these into ` +
          'amounts that add up to the total to the cent, the leftover cents to the largest parts.',
        example: 5_000,
      }),
  })
  .openapi('CostShareInput');

const termFields = {
  purpose: z.string().openapi({
    description: `What the money is for, on one line: 1 to ${MAX_COST_PURPOSE_LENGTH} characters.`,
    example: 'Studio rental for the shoot',
  }),
  totalCents: z
    .number()
    .int()
    .openapi({
      description:
        'What it costs in all, in cents: from one unit of the currency to what the deployment ' +
        'allows (`COST_MAX_CENTS`, 10,000 units unless set).',
      example: 50_000,
    }),
  deadline: z.iso.datetime().openapi({
    description: 'By when every share is to be paid: 1 to 60 days away.',
    example: '2027-01-15T18:00:00Z',
  }),
  buyerId: z.uuid().openapi({
    description: 'The owner or member who pays the vendor: whoever proposes it if left out.',
  }),
  receiptRequired: z.boolean().openapi({
    description: 'Whether the buyer shows a receipt once the money is released: yes if left out.',
  }),
  shares: z
    .array(CostShareInputSchema)
    .max(MAX_MEMBERS)
    .openapi({
      description:
        'One for each owner and member, all as amounts that add up to the total, or all as ' +
        `basis points that add up to ${TOTAL_BPS}. One member covers it all with zeros for the rest.`,
    }),
};

const CostInputSchema = z
  .strictObject({
    taskId: z.uuid().openapi({ description: 'A task you created, whose work the money is for.' }),
    purpose: termFields.purpose,
    totalCents: termFields.totalCents,
    deadline: termFields.deadline,
    buyerId: termFields.buyerId.optional(),
    receiptRequired: termFields.receiptRequired.optional(),
    shares: termFields.shares,
  })
  .openapi('CostInput');

const CostCounterSchema = z
  .strictObject({
    basedOnVersion: z
      .number()
      .int()
      .openapi({
        description:
          'The version you answer, as you read it: one superseded meanwhile is 409 ' +
          '`cost_version_superseded`.',
      }),
    purpose: termFields.purpose.optional(),
    totalCents: termFields.totalCents.optional(),
    deadline: termFields.deadline.optional(),
    buyerId: termFields.buyerId.optional(),
    receiptRequired: termFields.receiptRequired.optional(),
    shares: termFields.shares.optional(),
  })
  .openapi('CostCounter', {
    description: 'What the next version changes: anything left out stays as it was.',
  });

const versionField = z
  .number()
  .int()
  .openapi({
    description:
      'The version you answer, as you read it: one superseded by a counter-offer meanwhile is 409 ' +
      '`cost_version_superseded`.',
  });

const reasonField = z.string().openapi({
  description: `Why, for everyone in the project to read: 1 to ${MAX_COST_REASON_LENGTH} characters.`,
  example: 'We can borrow the gear instead.',
});

const CostVersionSchema = z.strictObject({ version: versionField }).openapi('CostApprovalInput');

const CostDeclineSchema = z
  .strictObject({ version: versionField, reason: reasonField })
  .openapi('CostDecline');

const CostCancelSchema = z.strictObject({ reason: reasonField }).openapi('CostCancel');

const CostReceiptInputSchema = z
  .strictObject({
    assetId: z
      .uuid()
      .nullable()
      .optional()
      .openapi({
        description:
          "The receipt: one of the project's files or links, added first. Needed when the cost " +
          'needs a receipt (422 `cost_receipt_invalid`); 404 `asset_not_found` for none.',
      }),
    spentCents: z.number().int().openapi({
      description:
        "What you spent, in cents of the cost's currency: from 0 up to the most a cost is.",
    }),
    note: z
      .string()
      .nullable()
      .optional()
      .openapi({
        description: `Anything to say with it: 1 to ${String(MAX_COST_RECEIPT_NOTE_LENGTH)} characters.`,
      }),
  })
  .openapi('CostReceiptInput');

const CostChangeSchema = z
  .object({
    id: z.uuid(),
    from: z
      .enum(COST_STATUSES)
      .nullable()
      .openapi({ description: 'What it was before; null when it was proposed.' }),
    to: z.enum(COST_STATUSES),
    version: z.number().int().openapi({ description: 'Its version after the change.' }),
    by: z
      .object({ userId: z.uuid(), via: z.enum(ACTOR_CHANNELS) })
      .nullable()
      .openapi({ description: "Who changed it, and how; null when one of Troupe's rules did." }),
    rule: z
      .enum(COST_RULES)
      .nullable()
      .openapi({
        description:
          'The rule that changed it, when nobody did: `shares_asked`, `nothing_owed`, ' +
          '`all_paid`, `release_held`, `released`, `receipt_overdue`, `refunds_started`, ' +
          '`all_refunded`, or why Troupe cancelled it.',
      }),
    details: z
      .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
      .openapi({ description: 'Small facts about the change, such as amounts: never money ids.' }),
    at: z.iso.datetime(),
  })
  .openapi('CostChange', {
    description:
      "One change in a cost's history (#44): by a person, by hand, or by one of Troupe's rules.",
  });

const CostHistorySchema = z
  .object({ items: z.array(CostChangeSchema) })
  .openapi('CostHistory', { description: 'Every change to a cost, oldest first.' });

const ProjectParamsSchema = z.object({
  projectId: z.uuid().openapi({ param: { name: 'projectId', in: 'path' } }),
});

const CostParamsSchema = ProjectParamsSchema.extend({
  costId: z.uuid().openapi({ param: { name: 'costId', in: 'path' } }),
});

const CostsQuerySchema = PageQuerySchema.extend({
  status: z
    .enum(COST_STATUSES)
    .optional()
    .openapi({ description: 'Only costs in this state: `open` for those still to decide.' }),
});

const PATH = '/api/v1/projects/{projectId}/costs';

const costResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: CostSchema } },
});

const jsonBody = <T extends z.ZodType>(schema: T) => ({
  required: true,
  content: { 'application/json': { schema } },
});

const WRITE_PROBLEMS = problemResponses(400, 401, 403, 404, 409, 422, 429, 502);

const listCosts = createRoute({
  method: 'get',
  path: PATH,
  tags: ['Costs'],
  summary: "A project's shared costs",
  description: 'Newest first, for everyone who works in the project.',
  request: { params: ProjectParamsSchema, query: CostsQuerySchema },
  responses: {
    200: {
      description: 'A page of costs.',
      content: { 'application/json': { schema: CostPageSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 422, 429, 502),
  },
});

const getCost = createRoute({
  method: 'get',
  path: `${PATH}/{costId}`,
  tags: ['Costs'],
  summary: 'A shared cost',
  description:
    'For everyone who works in the project, with who has paid their share. 404 `cost_not_found` ' +
    'for none by that id.',
  request: { params: CostParamsSchema },
  responses: {
    200: {
      description: 'The cost.',
      content: { 'application/json': { schema: CostDetailSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 429, 502),
  },
});

const proposeCost = createRoute({
  method: 'post',
  path: PATH,
  tags: ['Costs'],
  summary: "Propose what a task's work costs",
  description:
    'Only whoever created the task (403 `not_allowed` for anyone else; 404 `task_not_found` for ' +
    'none), once the project is active (409 `project_forming`). It takes the currency of the ' +
    'agreement in force. Every owner and member has a share, zero for anyone who pays none of ' +
    'it, and the shares add up to the total: otherwise 422 `cost_invalid`, as for a total, ' +
    'deadline or buyer out of bounds. Whoever proposes it approves it; it is approved once ' +
    'everyone with a share approved the same version, and nobody pays before. Working alone, ' +
    `it is approved at once. ${BY_HAND}`,
  request: { params: ProjectParamsSchema, body: jsonBody(CostInputSchema) },
  responses: {
    201: costResponse('The cost: `approved` already when you work in the project alone.'),
    ...WRITE_PROBLEMS,
  },
});

const counterCost = createRoute({
  method: 'post',
  path: `${PATH}/{costId}/counter`,
  tags: ['Costs'],
  summary: 'Answer a cost with a counter-offer',
  description:
    'Anyone who works in the project, while the cost is open (409 `cost_not_open`), answering ' +
    'the version they read. The next version changes what you send, keeps the rest, and is ' +
    'checked again as a whole (422 `cost_invalid`; `counter_unchanged` when it changes nothing). ' +
    `Every approval of the version before is gone: only yours counts. ${BY_HAND}`,
  request: { params: CostParamsSchema, body: jsonBody(CostCounterSchema) },
  responses: {
    200: costResponse('The cost at its next version.'),
    ...WRITE_PROBLEMS,
  },
});

const approveCost = createRoute({
  method: 'post',
  path: `${PATH}/{costId}/approve`,
  tags: ['Costs'],
  summary: 'Approve a cost',
  description:
    'Anyone who works in the project, approving the version they read, while the cost is open ' +
    '(409 `cost_not_open`). The last approval approves the cost, once: from then on it stays as ' +
    `it is. Approving again changes nothing. ${BY_HAND}`,
  request: { params: CostParamsSchema, body: jsonBody(CostVersionSchema) },
  responses: {
    200: costResponse('The cost: `approved` once yours was the last approval.'),
    ...WRITE_PROBLEMS,
  },
});

const declineCost = createRoute({
  method: 'post',
  path: `${PATH}/{costId}/decline`,
  tags: ['Costs'],
  summary: 'Decline a cost',
  description:
    'Anyone who works in the project, declining the version they read, with why, while the ' +
    'cost is open (409 `cost_not_open`), even after approving it: one decline ends the cost. ' +
    `Whoever proposed the version counters it or cancels the cost instead (409 \`own_version\`). ${BY_HAND}`,
  request: { params: CostParamsSchema, body: jsonBody(CostDeclineSchema) },
  responses: {
    200: costResponse('The declined cost.'),
    ...WRITE_PROBLEMS,
  },
});

const cancelCost = createRoute({
  method: 'post',
  path: `${PATH}/{costId}/cancel`,
  tags: ['Costs'],
  summary: 'Cancel a cost',
  description:
    'Whoever proposed it, or an owner (403 `not_allowed` for anyone else), with why, before its ' +
    `money is released: a cost that ended already is 409 \`cost_ended\`. ${BY_HAND}`,
  request: { params: CostParamsSchema, body: jsonBody(CostCancelSchema) },
  responses: {
    200: costResponse('The cancelled cost.'),
    ...WRITE_PROBLEMS,
  },
});

const showReceipt = createRoute({
  method: 'post',
  path: `${PATH}/{costId}/receipt`,
  tags: ['Costs'],
  summary: 'Show what you spent of a released cost',
  description:
    'Only its buyer (403 `not_allowed` for anyone else), once Troupe released the money to them ' +
    '(409 `cost_not_released` before, and once a receipt is shown): what they spent, the ' +
    "receipt, from the project's files or links, unless the cost needs none, and a note. The " +
    'cost is completed. Still allowed once the project is done or cancelled, as a receipt can ' +
    `come after. ${BY_HAND}`,
  request: { params: CostParamsSchema, body: jsonBody(CostReceiptInputSchema) },
  responses: {
    200: costResponse('The completed cost.'),
    ...WRITE_PROBLEMS,
  },
});

const costHistory = createRoute({
  method: 'get',
  path: `${PATH}/{costId}/history`,
  tags: ['Costs'],
  summary: "A shared cost's history",
  description:
    'For everyone who works in the project: every change to the cost, oldest first, with who ' +
    "made it or the rule that did. Troupe's rules move the money; people only propose, answer, " +
    'cancel before the release, and show receipts. 404 `cost_not_found` for none by that id.',
  request: { params: CostParamsSchema },
  responses: {
    200: {
      description: "The cost's history.",
      content: { 'application/json': { schema: CostHistorySchema } },
    },
    ...problemResponses(400, 401, 403, 404, 429, 502),
  },
});

function iso(at: Date | null): string | null {
  return at?.toISOString() ?? null;
}

function toChange(change: CostChange): z.infer<typeof CostChangeSchema> {
  return {
    id: change.id,
    from: change.from,
    to: change.to,
    version: change.version,
    by: change.by === null ? null : { userId: change.by.userId, via: change.by.via },
    rule: change.rule,
    details: { ...change.details },
    at: change.at.toISOString(),
  };
}

function toCost({ cost, awaiting }: CostView): z.infer<typeof CostSchema> {
  return {
    id: cost.id,
    projectId: cost.projectId,
    taskId: cost.taskId,
    proposedBy: cost.proposedBy,
    purpose: cost.purpose,
    totalCents: cost.totalCents,
    currency: cost.currency,
    deadline: cost.deadline.toISOString(),
    buyerId: cost.buyerId,
    receiptRequired: cost.receiptRequired,
    shares: cost.shares.map(({ userId, amountCents }) => ({ userId, amountCents })),
    version: cost.version,
    versionBy: cost.versionBy,
    approvals: cost.approvals.map(({ userId, at }) => ({ userId, at: at.toISOString() })),
    awaiting: [...awaiting],
    status: cost.status,
    decidedBy: cost.decidedBy,
    decidedAt: iso(cost.decidedAt),
    reason: cost.reason,
    lapseReason: cost.lapseReason,
    fundedAt: iso(cost.fundedAt),
    releaseHeldAt: iso(cost.releaseHeldAt),
    releasedAt: iso(cost.releasedAt),
    receipt:
      cost.receipt === null
        ? null
        : {
            assetId: cost.receipt.assetId,
            spentCents: cost.receipt.spentCents,
            note: cost.receipt.note,
            at: cost.receipt.at.toISOString(),
          },
    receiptRemindedAt: iso(cost.receiptRemindedAt),
    refundedAt: iso(cost.refundedAt),
    createdAt: cost.createdAt.toISOString(),
    updatedAt: cost.updatedAt.toISOString(),
  };
}

function toCostDetail(detail: CostDetailView): z.infer<typeof CostDetailSchema> {
  return {
    ...toCost(detail),
    contributions: detail.contributions.map((contribution) => ({
      userId: contribution.userId,
      amountCents: contribution.amountCents,
      status: contribution.status,
      paidAt: iso(contribution.paidAt),
      releasedAt: iso(contribution.releasedAt),
      refundedAt: iso(contribution.refundedAt),
    })),
  };
}

/** A share as sent: only the fields given, as the domain tells amounts from basis points. */
function shareOf(share: z.infer<typeof CostShareInputSchema>): CostShareInput {
  return {
    userId: share.userId,
    ...(share.amountCents === undefined ? {} : { amountCents: share.amountCents }),
    ...(share.bps === undefined ? {} : { bps: share.bps }),
  };
}

/**
 * Shared costs (#42): proposed for tasks, and approved by everyone, by hand; their receipts and
 * history (#44).
 */
export function registerCostRoutes(app: OpenAPIHono<AppEnv>, costs: CostService): void {
  app.openapi(listCosts, async (c) => {
    const page = await costs.list(actorOf(c), c.req.valid('param').projectId, c.req.valid('query'));
    return c.json({ items: page.items.map(toCost), nextCursor: page.nextCursor }, 200);
  });

  app.openapi(getCost, async (c) => {
    const { projectId, costId } = c.req.valid('param');
    return c.json(toCostDetail(await costs.get(actorOf(c), projectId, costId)), 200);
  });

  app.openapi(proposeCost, async (c) => {
    const { projectId } = c.req.valid('param');
    const { deadline, shares, buyerId, receiptRequired, ...rest } = c.req.valid('json');
    const view = await costs.propose(actorOf(c), projectId, {
      ...rest,
      deadline: new Date(deadline),
      shares: shares.map(shareOf),
      ...(buyerId === undefined ? {} : { buyerId }),
      ...(receiptRequired === undefined ? {} : { receiptRequired }),
    });
    return c.json(toCost(view), 201);
  });

  app.openapi(counterCost, async (c) => {
    const { projectId, costId } = c.req.valid('param');
    const { basedOnVersion, purpose, totalCents, deadline, buyerId, receiptRequired, shares } =
      c.req.valid('json');
    const view = await costs.counter(actorOf(c), projectId, costId, {
      basedOnVersion,
      ...(purpose === undefined ? {} : { purpose }),
      ...(totalCents === undefined ? {} : { totalCents }),
      ...(deadline === undefined ? {} : { deadline: new Date(deadline) }),
      ...(buyerId === undefined ? {} : { buyerId }),
      ...(receiptRequired === undefined ? {} : { receiptRequired }),
      ...(shares === undefined ? {} : { shares: shares.map(shareOf) }),
    });
    return c.json(toCost(view), 200);
  });

  app.openapi(approveCost, async (c) => {
    const { projectId, costId } = c.req.valid('param');
    const view = await costs.approve(actorOf(c), projectId, costId, c.req.valid('json'));
    return c.json(toCost(view), 200);
  });

  app.openapi(declineCost, async (c) => {
    const { projectId, costId } = c.req.valid('param');
    const view = await costs.decline(actorOf(c), projectId, costId, c.req.valid('json'));
    return c.json(toCost(view), 200);
  });

  app.openapi(cancelCost, async (c) => {
    const { projectId, costId } = c.req.valid('param');
    const view = await costs.cancel(actorOf(c), projectId, costId, c.req.valid('json'));
    return c.json(toCost(view), 200);
  });

  app.openapi(showReceipt, async (c) => {
    const { projectId, costId } = c.req.valid('param');
    const { assetId, spentCents, note } = c.req.valid('json');
    const view = await costs.receipt(actorOf(c), projectId, costId, {
      spentCents,
      ...(assetId === undefined ? {} : { assetId }),
      ...(note === undefined ? {} : { note }),
    });
    return c.json(toCost(view), 200);
  });

  app.openapi(costHistory, async (c) => {
    const { projectId, costId } = c.req.valid('param');
    const changes = await costs.history(actorOf(c), projectId, costId);
    return c.json({ items: changes.map(toChange) }, 200);
  });
}
