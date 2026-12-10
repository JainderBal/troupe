import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import { SUPPORTED_CURRENCIES } from '../../domain/money.js';
import {
  MAX_SETTLE_UP_FILES,
  MAX_SETTLE_UP_LINKS,
  MAX_SETTLE_UP_NOTE_LENGTH,
  SETTLE_UP_STATUSES,
} from '../../domain/settle-ups.js';
import type { SettleUpService, SettleUpView } from '../../services/settle-ups.js';
import { actorOf } from '../middleware/authentication.js';
import { PageQuerySchema, problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';
import { AssetSchema, toAsset } from './assets.js';

const month = z.string().openapi({
  description: "The month the money came in, `YYYY-MM`, in the project's time zone.",
  example: '2027-03',
});

const SettleUpSchema = z
  .object({
    id: z.uuid(),
    projectId: z.uuid(),
    sourceKey: z.string().openapi({ description: 'The settled-up source of the terms (#95).' }),
    month,
    amountCents: z.number().int().openapi({
      description: 'What came in, in cents of its currency; 0 when nothing did.',
      example: 41_250,
    }),
    currency: z.enum(SUPPORTED_CURRENCIES).openapi({
      description: "The terms' currency when it was declared: what it is paid in.",
    }),
    status: z.enum(SETTLE_UP_STATUSES).openapi({
      description:
        '`declared` until its receiver pays it in, `paid` once Stripe says so (at once for ' +
        'nothing declared), or `cancelled` by its receiver, to declare again.',
    }),
    links: z.array(z.string()).openapi({ description: 'https links that show it.' }),
    files: z.array(AssetSchema).openapi({
      description: "The project's files that show it, as long as the project keeps them.",
    }),
    note: z.union([z.string(), z.null()]),
    declaredBy: z.uuid().openapi({ description: "The source's receiver, who declared it." }),
    declaredAt: z.iso.datetime(),
    paidAt: z.union([z.iso.datetime(), z.null()]),
    cancelledAt: z.union([z.iso.datetime(), z.null()]),
  })
  .openapi('SettleUp', {
    description:
      'What the receiver of a settled-up source declared for a month (#100), and whether they ' +
      'paid it in. Paid in, it is income of its source (`GET …/income?kind=settle_up`), split at ' +
      'the next payout.',
  });

const SettleUpListSchema = z
  .object({
    items: z.array(SettleUpSchema),
    nextCursor: z.union([z.string(), z.null()]),
  })
  .openapi('SettleUpList');

const NewSettleUpSchema = z
  .strictObject({
    sourceKey: z.string().max(64).openapi({
      description: 'A settled-up source of the terms in force that lands with you.',
      example: 'adsense',
    }),
    month,
    amountCents: z
      .number()
      .int()
      .openapi({
        description:
          "What came in, in cents of the terms' currency: 0 when nothing did, or from $1 to " +
          '$100,000.',
        example: 41_250,
      }),
    links: z
      .array(z.string())
      .max(MAX_SETTLE_UP_LINKS * 2)
      .optional()
      .openapi({
        description: `Up to ${String(MAX_SETTLE_UP_LINKS)} https links that show it, such as a report.`,
      }),
    assetIds: z
      .array(z.string())
      .max(MAX_SETTLE_UP_FILES * 2)
      .optional()
      .openapi({
        description: `Up to ${String(MAX_SETTLE_UP_FILES)} of the project's files that show it, uploaded first; no videos.`,
      }),
    note: z
      .string()
      .nullable()
      .optional()
      .openapi({
        description: `Up to ${MAX_SETTLE_UP_NOTE_LENGTH.toLocaleString('en-US')} characters.`,
      }),
  })
  .openapi('NewSettleUp');

const SettleUpCheckoutSchema = z
  .object({
    checkoutUrl: z.url().openapi({
      description:
        "Stripe's Checkout, where you pay it in. Open it at once: it is never kept, and ends " +
        'within the hour.',
    }),
    expiresAt: z.iso.datetime(),
  })
  .openapi('SettleUpCheckout');

const ProjectParamsSchema = z.object({
  projectId: z.uuid().openapi({ param: { name: 'projectId', in: 'path' } }),
});
const SettleUpParamsSchema = ProjectParamsSchema.extend({
  settleUpId: z.uuid().openapi({ param: { name: 'settleUpId', in: 'path' } }),
});

const SettleUpsQuerySchema = PageQuerySchema.extend({
  sourceKey: z.string().max(64).optional().openapi({ description: 'Only those of this source.' }),
  status: z.enum(SETTLE_UP_STATUSES).optional(),
});

const settleUpResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: SettleUpSchema } },
});

const PATH = '/api/v1/projects/{projectId}/settle-ups';
const READ_PROBLEMS = problemResponses(400, 401, 403, 404, 429, 502);
const WRITE_PROBLEMS = problemResponses(400, 401, 403, 404, 409, 429, 502);

const listSettleUps = createRoute({
  method: 'get',
  path: PATH,
  tags: ['Money'],
  summary: 'List the settle-ups',
  description:
    'Everyone who works in the project reads every declaration and what shows it, newest ' +
    'first. Members still joining get 403.',
  request: { params: ProjectParamsSchema, query: SettleUpsQuerySchema },
  responses: {
    200: {
      description: 'A page of settle-ups.',
      content: { 'application/json': { schema: SettleUpListSchema } },
    },
    ...READ_PROBLEMS,
  },
});

const getSettleUp = createRoute({
  method: 'get',
  path: `${PATH}/{settleUpId}`,
  tags: ['Money'],
  summary: 'Read a settle-up',
  description: 'Everyone who works in the project.',
  request: { params: SettleUpParamsSchema },
  responses: { 200: settleUpResponse('The settle-up.'), ...READ_PROBLEMS },
});

const declareSettleUp = createRoute({
  method: 'post',
  path: PATH,
  tags: ['Money'],
  summary: 'Declare what a settled-up source brought in',
  description:
    'Only the member the terms in force say the source lands with (403 `not_receiver`), in the ' +
    "web app: what came in for a month, from the project's first to this one, in the terms' " +
    'currency, with links and files that show it. Nothing at all is `paid` at once. A month ' +
    'with a declaration waiting to be paid in takes no other (409 `settle_up_open`); a paid ' +
    'one never changes, so a correction is a new declaration. 422 `settle_up_invalid` lists ' +
    'every field that is wrong.',
  request: {
    params: ProjectParamsSchema,
    body: { required: true, content: { 'application/json': { schema: NewSettleUpSchema } } },
  },
  responses: {
    201: settleUpResponse('Declared.'),
    ...problemResponses(400, 401, 403, 404, 409, 422, 429, 502),
  },
});

const paySettleUp = createRoute({
  method: 'post',
  path: `${PATH}/{settleUpId}/pay`,
  tags: ['Money'],
  summary: 'Pay a settle-up in',
  description:
    "Its declarer only, in the web app: opens Stripe's Checkout for what they declared, or hands " +
    'out the one still open. Once Stripe says it is paid, the settle-up is `paid`, and the ' +
    'ledger has it as income of its source. Never stored or cached.',
  request: { params: SettleUpParamsSchema },
  responses: {
    200: {
      description: 'The Checkout to pay it in.',
      content: { 'application/json': { schema: SettleUpCheckoutSchema } },
    },
    ...WRITE_PROBLEMS,
  },
});

const cancelSettleUp = createRoute({
  method: 'post',
  path: `${PATH}/{settleUpId}/cancel`,
  tags: ['Money'],
  summary: 'Cancel a settle-up',
  description:
    'Its declarer only, in the web app, while it waits to be paid in: its Checkout ends, and ' +
    'the month can be declared again. One paid meanwhile is 409 `settle_up_paid`.',
  request: { params: SettleUpParamsSchema },
  responses: { 200: settleUpResponse('Cancelled.'), ...WRITE_PROBLEMS },
});

export function toSettleUp({ settleUp, files }: SettleUpView): z.infer<typeof SettleUpSchema> {
  return {
    id: settleUp.id,
    projectId: settleUp.projectId,
    sourceKey: settleUp.sourceKey,
    month: settleUp.month,
    amountCents: settleUp.amountCents,
    currency: settleUp.currency,
    status: settleUp.status,
    links: [...settleUp.links],
    files: files.map(toAsset),
    note: settleUp.note,
    declaredBy: settleUp.declaredBy,
    declaredAt: settleUp.declaredAt.toISOString(),
    paidAt: settleUp.paidAt?.toISOString() ?? null,
    cancelledAt: settleUp.cancelledAt?.toISOString() ?? null,
  };
}

export function registerSettleUpRoutes(app: OpenAPIHono<AppEnv>, settleUps: SettleUpService): void {
  app.openapi(listSettleUps, async (c) => {
    const { projectId } = c.req.valid('param');
    const page = await settleUps.list(actorOf(c), projectId, c.req.valid('query'));
    return c.json({ items: page.items.map(toSettleUp), nextCursor: page.nextCursor }, 200);
  });

  app.openapi(getSettleUp, async (c) => {
    const { projectId, settleUpId } = c.req.valid('param');
    return c.json(toSettleUp(await settleUps.get(actorOf(c), projectId, settleUpId)), 200);
  });

  app.openapi(declareSettleUp, async (c) => {
    const { projectId } = c.req.valid('param');
    const view = await settleUps.declare(actorOf(c), projectId, c.req.valid('json'));
    return c.json(toSettleUp(view), 201);
  });

  app.openapi(paySettleUp, async (c) => {
    const { projectId, settleUpId } = c.req.valid('param');
    const { checkoutUrl, expiresAt } = await settleUps.pay(actorOf(c), projectId, settleUpId);
    c.header('Cache-Control', 'no-store');
    return c.json({ checkoutUrl, expiresAt: expiresAt.toISOString() }, 200);
  });

  app.openapi(cancelSettleUp, async (c) => {
    const { projectId, settleUpId } = c.req.valid('param');
    return c.json(toSettleUp(await settleUps.cancel(actorOf(c), projectId, settleUpId)), 200);
  });
}
