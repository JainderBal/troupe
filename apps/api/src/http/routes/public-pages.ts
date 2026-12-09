import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import type { MiddlewareHandler } from 'hono';
import type { PublicPage } from '../../domain/public-pages.js';
import type { PublicPageService } from '../../services/public-pages.js';
import { clientAddress } from '../middleware/rate-limit.js';
import { PUBLIC } from '../openapi.js';
import { problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';
import { PaySchema } from './roles.js';

/** Where the project page is served (#92). Its token is never logged (ADR 0025). */
export const PUBLIC_PAGES_PATH = '/api/v1/public/pages';

const PagePersonSchema = z
  .object({
    displayName: z.string().openapi({ example: 'Ada Lovelace' }),
    avatarUrl: z.string().nullable(),
  })
  .openapi('PagePerson', {
    description: 'Someone on the page: a name and a picture, and no more.',
  });

const PageRoleSchema = z
  .object({
    id: z.uuid().openapi({ description: 'The role, for applying to it (#93).' }),
    title: z.string().openapi({ example: 'Editor' }),
    description: z.string().nullable(),
    pay: PaySchema,
    slots: z.number().int().openapi({ description: 'How many people the role takes.' }),
    slotsLeft: z.number().int().openapi({ description: 'The slots nobody has been picked for.' }),
    adultsOnly: z.boolean().openapi({ description: 'Applicants confirm they are 18 or older.' }),
    inPerson: z.boolean(),
    location: z.string().nullable().openapi({ description: 'Where, for an in-person role.' }),
    questions: z.array(z.string()).openapi({ description: 'What an application answers.' }),
    videoRequired: z.boolean().openapi({ description: 'Whether applying needs a video link.' }),
  })
  .openapi('PageRole', { description: 'An open role, as applicants read it.' });

const PublicPageSchema = z
  .object({
    title: z.string().openapi({ example: 'Night Market' }),
    description: z.string().openapi({
      description: 'Markdown: the part of the idea the organizer makes public. Never the plan.',
    }),
    pitchVideoUrl: z.string().nullable().openapi({
      description: 'The pitch video, where the organizer posted it. Troupe stores only the link.',
    }),
    owners: z.array(PagePersonSchema).openapi({
      description: 'The organizers, always on the page, earliest joined first.',
    }),
    members: z.array(PagePersonSchema).openapi({
      description: 'The members who chose to be on the page, earliest joined first.',
    }),
    roles: z
      .array(PageRoleSchema)
      .openapi({ description: "The open roles, in the project's order." }),
  })
  .openapi('PublicPage', {
    description:
      'A project page, as anyone with its link sees it. It holds what the organizer made public ' +
      'and the members who chose to be on it, and nothing from inside the project.',
  });

const PageParamsSchema = z.object({
  token: z
    .string()
    .openapi({ param: { name: 'token', in: 'path' }, description: "From the page's link." }),
});

const PageQuerySchema = z.object({
  ref: z
    .union([z.string(), z.array(z.string())])
    .optional()
    .openapi({
      param: { name: 'ref', in: 'query' },
      description:
        'The referral code of the member who shared the link (#14), whose visits it counts. ' +
        "One that isn't a current member's counts as nobody's; given twice, the first counts.",
    }),
});

const viewPage = createRoute({
  method: 'get',
  path: `${PUBLIC_PAGES_PATH}/{token}`,
  tags: ['Project page'],
  summary: 'Open a project page',
  description:
    'For anyone with the link, signed in or not. A draft, closed or rotated page, and a link ' +
    'that never was one, are all the same 404 `page_not_found`. Each view counts as a visit, ' +
    "once an hour per visitor, unless it is by the project's own members. Answers are never " +
    'indexed, cached or sent on as a referrer, and each address has its own limit.',
  security: PUBLIC,
  request: { params: PageParamsSchema, query: PageQuerySchema },
  responses: {
    200: {
      description: 'The page.',
      content: { 'application/json': { schema: PublicPageSchema } },
    },
    ...problemResponses(404, 429),
  },
});

/**
 * What every answer from a public page carries, a 404 or a 429 too: search engines leave it out,
 * nothing keeps a copy, and links on it don't pass its address on.
 */
function pageHeaders(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    await next();
    c.res.headers.set('X-Robots-Tag', 'noindex, nofollow');
    c.res.headers.set('Referrer-Policy', 'no-referrer');
    c.res.headers.set('Cache-Control', 'no-store');
  };
}

function toPage(page: PublicPage): z.infer<typeof PublicPageSchema> {
  return {
    title: page.title,
    description: page.description,
    pitchVideoUrl: page.pitchVideoUrl,
    owners: [...page.owners],
    members: [...page.members],
    roles: page.roles.map((role) => ({ ...role, questions: [...role.questions] })),
  };
}

/**
 * The unlisted project page (#92), for anyone with its link.
 *
 * @param pageLimit counts views per address
 * @param trustedProxies how many proxies stand in front of the API, to find the client's address
 */
export function registerPublicPageRoutes(
  app: OpenAPIHono<AppEnv>,
  publicPages: PublicPageService,
  pageLimit: MiddlewareHandler<AppEnv>,
  trustedProxies: number,
): void {
  app.use(`${PUBLIC_PAGES_PATH}/*`, pageHeaders(), pageLimit);

  app.openapi(viewPage, async (c) => {
    const { token } = c.req.valid('param');
    const { ref } = c.req.valid('query');
    const page = await publicPages.view(token, {
      address: clientAddress(c, trustedProxies),
      userAgent: c.req.header('user-agent') ?? '',
      ref: (Array.isArray(ref) ? ref[0] : ref) ?? null,
      userId: c.get('userId') ?? null,
    });
    return c.json(toPage(page), 200);
  });
}
