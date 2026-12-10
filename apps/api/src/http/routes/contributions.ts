import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import { CONTRIBUTION_STATUSES } from '../../domain/contributions.js';
import { COST_STATUSES } from '../../domain/costs.js';
import { SUPPORTED_CURRENCIES } from '../../domain/money.js';
import type { ContributionService, ContributionView } from '../../services/contributions.js';
import { actorOf } from '../middleware/authentication.js';
import { PageQuerySchema, problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';

const ContributionSchema = z
  .object({
    id: z.uuid(),
    projectId: z.uuid(),
    projectTitle: z.string(),
    costId: z.uuid(),
    purpose: z.string().openapi({ description: 'What the cost is for.' }),
    amountCents: z.number().int().openapi({ description: 'Your share, in cents: above 0.' }),
    currency: z.enum(SUPPORTED_CURRENCIES),
    deadline: z.iso.datetime().openapi({ description: "By when the cost's shares are paid." }),
    buyerId: z.uuid().openapi({ description: 'Who buys what the cost is for.' }),
    costStatus: z.enum(COST_STATUSES).openapi({
      description: '`funding` while its shares are paid; `funded` once every one of them is.',
    }),
    status: z.enum(CONTRIBUTION_STATUSES).openapi({
      description:
        '`requested` until you pay it; `paid`; `cancelled` when the cost ended before you paid; ' +
        '`refunded` once what you paid went back to you.',
    }),
    paidAt: z.iso.datetime().nullable(),
    cancelledAt: z.iso.datetime().nullable(),
    createdAt: z.iso.datetime().openapi({ description: 'When Troupe asked you for it.' }),
  })
  .openapi('Contribution', {
    description:
      'Your share of a cost everyone approved (#43), paid through Stripe Checkout. Your payment ' +
      'details stay with Stripe.',
  });

const ContributionPageSchema = z
  .object({ items: z.array(ContributionSchema), nextCursor: z.string().nullable() })
  .openapi('ContributionPage');

const ContributionCheckoutSchema = z
  .object({
    url: z.url().openapi({ description: "Stripe's page, where you pay your share." }),
    expiresAt: z.iso.datetime().openapi({ description: 'When the page stops taking payment.' }),
  })
  .openapi('ContributionCheckout');

const ContributionsQuerySchema = PageQuerySchema.extend({
  status: z
    .enum(CONTRIBUTION_STATUSES)
    .optional()
    .openapi({ description: 'Only shares in this state: `requested` for those still to pay.' }),
});

const ContributionParamsSchema = z.object({
  contributionId: z.uuid().openapi({ param: { name: 'contributionId', in: 'path' } }),
});

const PATH = '/api/v1/me/contributions';

const listContributions = createRoute({
  method: 'get',
  path: PATH,
  tags: ['Costs'],
  summary: 'Your shares of costs',
  description: 'Newest first, across your projects. Never for an agent.',
  request: { query: ContributionsQuerySchema },
  responses: {
    200: {
      description: 'A page of your shares.',
      content: { 'application/json': { schema: ContributionPageSchema } },
    },
    ...problemResponses(400, 401, 403, 422, 429),
  },
});

const openCheckout = createRoute({
  method: 'post',
  path: `${PATH}/{contributionId}/checkout`,
  tags: ['Costs'],
  summary: 'Pay your share',
  description:
    "Stripe's page where you pay your share: the one already open while it has time left, or a " +
    'new one, which closes the one before. Never stored or logged, and `Cache-Control: ' +
    'no-store`. 404 `contribution_not_found` for a share that is not yours; 409 ' +
    '`contribution_paid`, `contribution_processing` while Stripe confirms what you paid, ' +
    '`contribution_closed` once the cost ended, `cost_deadline_passed`, ' +
    '`contribution_changed` when another request opened one meanwhile, or `stripe_off` when ' +
    'payments are off; 502 when Stripe fails. Never for an agent.',
  request: { params: ContributionParamsSchema },
  responses: {
    200: {
      description: 'The page.',
      headers: z.object({ 'Cache-Control': z.literal('no-store') }),
      content: { 'application/json': { schema: ContributionCheckoutSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 409, 429, 502),
  },
});

function iso(at: Date | null): string | null {
  return at?.toISOString() ?? null;
}

function toContribution({
  contribution,
  cost,
  project,
}: ContributionView): z.infer<typeof ContributionSchema> {
  return {
    id: contribution.id,
    projectId: project.id,
    projectTitle: project.title,
    costId: cost.id,
    purpose: cost.purpose,
    amountCents: contribution.amountCents,
    currency: contribution.currency,
    deadline: cost.deadline.toISOString(),
    buyerId: cost.buyerId,
    costStatus: cost.status,
    status: contribution.status,
    paidAt: iso(contribution.paidAt),
    cancelledAt: iso(contribution.cancelledAt),
    createdAt: contribution.createdAt.toISOString(),
  };
}

/** Each member's own shares of costs (#43), and the Checkout where they pay one. */
export function registerContributionRoutes(
  app: OpenAPIHono<AppEnv>,
  contributions: ContributionService,
): void {
  app.openapi(listContributions, async (c) => {
    const page = await contributions.list(actorOf(c), c.req.valid('query'));
    return c.json({ items: page.items.map(toContribution), nextCursor: page.nextCursor }, 200);
  });

  app.openapi(openCheckout, async (c) => {
    const { contributionId } = c.req.valid('param');
    const checkout = await contributions.checkout(actorOf(c), contributionId);
    // The Checkout is the member's alone: never kept, by a cache or by idempotent replays.
    c.header('Cache-Control', 'no-store');
    return c.json({ url: checkout.url, expiresAt: checkout.expiresAt.toISOString() }, 200);
  });
}
