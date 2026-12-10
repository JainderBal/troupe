import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import type { MiddlewareHandler } from 'hono';
import { PLEDGE_STATUSES } from '../../domain/campaigns.js';
import { SUPPORTED_CURRENCIES } from '../../domain/money.js';
import type { PledgeService, PledgeView } from '../../services/pledges.js';
import { PUBLIC } from '../openapi.js';
import { problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';
import { PageParamsSchema, pageHeaders, PUBLIC_PAGES_PATH } from './public-pages.js';

/** Where a backer's own link to their pledge is read and used (#97). */
export const PUBLIC_PLEDGES_PATH = '/api/v1/public/pledges';

const PledgeInputSchema = z
  .strictObject({
    email: z.string().openapi({
      description:
        'Where Troupe sends the backer their link to see or cancel the pledge. Stripe gets it ' +
        "too, for the backer's receipts.",
      example: 'backer@example.com',
    }),
    amountCents: z.number().int().openapi({
      description: "What they pledge, in the campaign's currency: at least the reward's minimum.",
      example: 2500,
    }),
    rewardId: z.uuid().nullable().optional().openapi({
      description: 'The reward they choose, from the page; leave it out for none.',
    }),
    ref: z
      .string()
      .nullable()
      .optional()
      .openapi({
        description:
          "The `ref` of the link they came with (#14), which credits a member. One that isn't a " +
          "current member's counts as nobody's.",
      }),
  })
  .openapi('PledgeInput');

const PledgeCheckoutSchema = z
  .object({
    checkoutUrl: z.url().openapi({
      description:
        "Stripe's page where the backer saves a card. Send them there at once: it works for an " +
        'hour, and Troupe never shows it again.',
    }),
  })
  .openapi('PledgeCheckout');

const PledgeTokenSchema = z
  .strictObject({
    token: z.string().min(16).max(128).openapi({
      description: 'The token from the pledge link (after `#token=`).',
    }),
  })
  .openapi('PledgeToken');

const BackerPledgeSchema = z
  .object({
    projectTitle: z.string(),
    status: z.enum(PLEDGE_STATUSES).openapi({
      description: '`active` until the backer cancels it; then `cancelled`.',
    }),
    amountCents: z.number().int(),
    currency: z.enum(SUPPORTED_CURRENCIES).openapi({ example: 'usd' }),
    reward: z
      .object({ title: z.string(), description: z.string().nullable() })
      .nullable()
      .openapi({ description: 'The reward they chose; null for none.' }),
    deadline: z.iso.datetime().openapi({
      description: 'When the campaign ends: the card is charged then only if it reached its goal.',
    }),
    activatedAt: z.iso.datetime().nullable(),
    cancelledAt: z.iso.datetime().nullable(),
    cancellable: z.boolean().openapi({ description: 'Whether the backer can still cancel it.' }),
  })
  .openapi('BackerPledge', {
    description:
      'A pledge, as its backer sees it through their link. Never the card: Stripe keeps it.',
  });

const openPledge = createRoute({
  method: 'post',
  path: `${PUBLIC_PAGES_PATH}/{token}/pledges`,
  tags: ['Backing'],
  summary: 'Pledge to a project',
  description:
    "For anyone with the page's link, no sign-in needed, while its campaign is live, until an " +
    'hour before the deadline (409 `campaign_not_live`, `pledges_closed`). It answers with ' +
    "Stripe's Checkout, where the backer saves a card and pays nothing: the card is charged " +
    'only if pledges reach the goal. Once Stripe saved it, Troupe emails them their own link ' +
    'to see or cancel the pledge. A reward whose places are all taken is 409 `reward_gone`. ' +
    'Each address can pledge a few times an hour.',
  security: PUBLIC,
  request: {
    params: PageParamsSchema,
    body: { required: true, content: { 'application/json': { schema: PledgeInputSchema } } },
  },
  responses: {
    201: {
      description: 'Where to send the backer.',
      content: { 'application/json': { schema: PledgeCheckoutSchema } },
    },
    ...problemResponses(400, 404, 409, 422, 429, 502),
  },
});

const tokenBody = {
  required: true,
  content: { 'application/json': { schema: PledgeTokenSchema } },
} as const;

const pledgeResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: BackerPledgeSchema } },
});

const previewPledge = createRoute({
  method: 'post',
  path: `${PUBLIC_PLEDGES_PATH}/preview`,
  tags: ['Backing'],
  summary: 'What a pledge link is for',
  description:
    'For the page a pledge link opens: the pledge, and whether it can still be cancelled. The ' +
    'token travels in the body, never in a URL that could be logged.',
  security: PUBLIC,
  request: { body: tokenBody },
  responses: {
    200: pledgeResponse('The pledge.'),
    ...problemResponses(400, 404, 429),
  },
});

const cancelPledge = createRoute({
  method: 'post',
  path: `${PUBLIC_PLEDGES_PATH}/cancel`,
  tags: ['Backing'],
  summary: 'Cancel a pledge',
  description:
    "Through the backer's own link, until the campaign's deadline (409 `pledge_locked` after). " +
    'Troupe then takes the card off in Stripe, so it is never charged. Cancelling it again ' +
    'changes nothing.',
  security: PUBLIC,
  request: { body: tokenBody },
  responses: {
    200: pledgeResponse('The pledge, cancelled.'),
    ...problemResponses(400, 404, 409, 429),
  },
});

function toBackerPledge(view: PledgeView): z.infer<typeof BackerPledgeSchema> {
  const { pledge, reward } = view;
  return {
    projectTitle: view.projectTitle,
    status: pledge.status,
    amountCents: pledge.amountCents,
    currency: view.currency,
    reward: reward === null ? null : { title: reward.title, description: reward.description },
    deadline: view.deadline.toISOString(),
    activatedAt: pledge.activatedAt?.toISOString() ?? null,
    cancelledAt: pledge.cancelledAt?.toISOString() ?? null,
    cancellable: view.cancellable,
  };
}

/**
 * Backing a project (#97), for anyone with its page's link, and each backer's own link to their
 * pledge.
 *
 * @param pageLimit counts every call per address, with the page's views
 * @param pledgeLimit counts opened pledges per address, each of which makes a Checkout in Stripe
 */
export function registerPledgeRoutes(
  app: OpenAPIHono<AppEnv>,
  pledges: PledgeService,
  pageLimit: MiddlewareHandler<AppEnv>,
  pledgeLimit: MiddlewareHandler<AppEnv>,
): void {
  // Pledging goes through the page's own path, which has its headers and limit already.
  app.use(`${PUBLIC_PAGES_PATH}/:token/pledges`, pledgeLimit);
  app.use(`${PUBLIC_PLEDGES_PATH}/*`, pageHeaders(), pageLimit);

  app.openapi(openPledge, async (c) => {
    const { token } = c.req.valid('param');
    const { checkoutUrl } = await pledges.open(token, c.req.valid('json'));
    // The Checkout is the backer's alone: never kept, by a cache or by idempotent replays.
    c.header('Cache-Control', 'no-store');
    return c.json({ checkoutUrl }, 201);
  });

  app.openapi(previewPledge, async (c) => {
    return c.json(toBackerPledge(await pledges.preview(c.req.valid('json').token)), 200);
  });

  app.openapi(cancelPledge, async (c) => {
    return c.json(toBackerPledge(await pledges.cancel(c.req.valid('json').token)), 200);
  });
}
