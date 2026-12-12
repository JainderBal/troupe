import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import type { MiddlewareHandler } from 'hono';
import type { CreditView } from '../../domain/credits.js';
import type { CreditService } from '../../services/credits.js';
import { actorOf } from '../middleware/authentication.js';
import { PageQuerySchema, problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';

const CreditSchema = z
  .object({
    id: z.uuid(),
    projectTitle: z.string().openapi({
      description: "The project's title when it was completed.",
      example: 'Night Market',
    }),
    roleTitle: z.string().openapi({
      description:
        'The open role they were picked for, as it was called then; otherwise `Organizer` for an ' +
        'owner and `Member` for anyone else.',
      example: 'Editor',
    }),
    releasedOn: z.iso.date().openapi({
      description: 'The release date the terms agreed, or the day the project was completed.',
      example: '2027-03-01',
    }),
    backers: z.number().int().openapi({
      description: "Backers whose pledge was charged, brought by the member's link.",
      example: 12,
    }),
    buyers: z.number().int().openapi({
      description: "Buyers of what the project sold, brought by the member's link.",
      example: 4,
    }),
    pageUrl: z
      .url()
      .nullable()
      .openapi({
        description:
          "The project's page with the member's own link, while the page is open; null once it " +
          'closes. A visitor who backs or buys from it counts toward this credit.',
        example: 'https://troupe.example/p/AbCdEfGhIjKlMnOpQrStUv?ref=ada',
      }),
  })
  .openapi('Credit', {
    description: 'A project the creator shipped, as their profile shows it: counts, never money.',
  });

const MyCreditSchema = CreditSchema.extend({
  projectId: z.uuid(),
  hidden: z.boolean().openapi({ description: 'Whether your profile leaves it out.' }),
  createdAt: z.iso.datetime(),
}).openapi('MyCredit', { description: 'One of your own credits, hidden or shown.' });

const CreditPageSchema = z
  .object({ items: z.array(CreditSchema), nextCursor: z.string().nullable() })
  .openapi('CreditPage');

const MyCreditPageSchema = z
  .object({ items: z.array(MyCreditSchema), nextCursor: z.string().nullable() })
  .openapi('MyCreditPage');

const CreditChoiceSchema = z
  .strictObject({
    hidden: z.boolean().openapi({ description: 'Whether your profile leaves it out.' }),
  })
  .openapi('CreditChoice');

const HandleParamSchema = z.object({
  handle: z
    .string()
    .max(100)
    .openapi({ param: { name: 'handle', in: 'path' }, example: 'ada.l' }),
});

const CreditParamsSchema = z.object({
  creditId: z.uuid().openapi({ param: { name: 'creditId', in: 'path' } }),
});

export function toCredit({
  credit,
  backers,
  buyers,
  pageUrl,
}: CreditView): z.infer<typeof CreditSchema> {
  return {
    id: credit.id,
    projectTitle: credit.projectTitle,
    roleTitle: credit.roleTitle,
    releasedOn: credit.releasedOn,
    backers,
    buyers,
    pageUrl,
  };
}

export function toMyCredit(view: CreditView): z.infer<typeof MyCreditSchema> {
  const { credit } = view;
  return {
    ...toCredit(view),
    projectId: credit.projectId,
    hidden: credit.hidden,
    createdAt: credit.createdAt.toISOString(),
  };
}

/**
 * Credits (#101): the projects a creator shipped, on their profile for those who may see it (#89),
 * and their own, which they hide or show. Reading someone's counts against the same per-user
 * lookup limit as their profile.
 */
export function registerCreditRoutes(
  app: OpenAPIHono<AppEnv>,
  credits: CreditService,
  lookupLimit: MiddlewareHandler<AppEnv>,
): void {
  const creatorCredits = createRoute({
    method: 'get',
    path: '/api/v1/creators/{handle}/credits',
    tags: ['Creators'],
    summary: "List a creator's credits",
    description:
      'The projects they shipped that they have not hidden, latest release first, with the ' +
      "backers and buyers their link brought, counted now. Only for those who may see the creator's " +
      'profile: anyone else gets the same 404 as for a handle nobody holds.',
    middleware: lookupLimit,
    request: { params: HandleParamSchema, query: PageQuerySchema },
    responses: {
      200: {
        description: 'A page of credits.',
        content: { 'application/json': { schema: CreditPageSchema } },
      },
      ...problemResponses(400, 401, 404, 429, 502),
    },
  });

  const myCredits = createRoute({
    method: 'get',
    path: '/api/v1/me/credits',
    tags: ['Creators'],
    summary: 'List your credits',
    description: 'Every project you shipped, hidden credits too, latest release first.',
    request: { query: PageQuerySchema },
    responses: {
      200: {
        description: 'A page of your credits.',
        content: { 'application/json': { schema: MyCreditPageSchema } },
      },
      ...problemResponses(400, 401, 429, 502),
    },
  });

  const chooseCredit = createRoute({
    method: 'patch',
    path: '/api/v1/me/credits/{creditId}',
    tags: ['Creators'],
    summary: 'Hide or show one of your credits',
    description:
      "Your profile leaves out a hidden credit; you still see it here. Someone else's credit is a " +
      '404, as is one that does not exist.',
    request: {
      params: CreditParamsSchema,
      body: { required: true, content: { 'application/json': { schema: CreditChoiceSchema } } },
    },
    responses: {
      200: {
        description: 'The credit, hidden or shown.',
        content: { 'application/json': { schema: MyCreditSchema } },
      },
      ...problemResponses(400, 401, 403, 404, 429, 502),
    },
  });

  app.openapi(creatorCredits, async (c) => {
    const { handle } = c.req.valid('param');
    const page = await credits.ofCreator(actorOf(c), handle, c.req.valid('query'));
    return c.json({ items: page.items.map(toCredit), nextCursor: page.nextCursor }, 200);
  });

  app.openapi(myCredits, async (c) => {
    const page = await credits.mine(actorOf(c), c.req.valid('query'));
    return c.json({ items: page.items.map(toMyCredit), nextCursor: page.nextCursor }, 200);
  });

  app.openapi(chooseCredit, async (c) => {
    const { creditId } = c.req.valid('param');
    const { hidden } = c.req.valid('json');
    return c.json(toMyCredit(await credits.setHidden(actorOf(c), creditId, hidden)), 200);
  });
}
