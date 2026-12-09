import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import { PAGE_STATUSES } from '../../domain/projects.js';
import type { PageView, ProjectPageService } from '../../services/project-pages.js';
import { actorOf } from '../middleware/authentication.js';
import { problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';

const ProjectParamsSchema = z.object({
  projectId: z.uuid().openapi({ param: { name: 'projectId', in: 'path' } }),
});

const PitchPageSchema = z
  .object({
    status: z.enum(PAGE_STATUSES).openapi({
      description:
        '`draft` until an owner first opens it; then `open`, when its link works, or `closed`, ' +
        'when it does not.',
    }),
    url: z
      .string()
      .nullable()
      .openapi({
        description:
          'The link to share, on the web app: null until the page is first opened. Rotating ' +
          'replaces it, and the old one stops working.',
        example: 'https://app.troupe.example/p/Mx3d4QvQ8b2Lw1u0k9zZ7A',
      }),
    openedAt: z.iso.datetime().nullable().openapi({ description: 'When it was last opened.' }),
    closedAt: z.iso.datetime().nullable().openapi({ description: 'When it was closed.' }),
  })
  .openapi('PitchPage', {
    description:
      "The project's unlisted page, as its owners see it: the pitch video and the description, " +
      'for anyone with the link. The plan is never on it.',
  });

function pageResponse(description: string) {
  return { description, content: { 'application/json': { schema: PitchPageSchema } } };
}

const getPage = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/page',
  tags: ['Project page'],
  summary: 'Get the project page',
  description: 'Owners only. Whether the page is open, and its link.',
  request: { params: ProjectParamsSchema },
  responses: {
    200: pageResponse('The page.'),
    ...problemResponses(400, 401, 403, 404, 429, 502),
  },
});

const openPage = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/page/open',
  tags: ['Project page'],
  summary: 'Open the project page',
  description:
    'Owners only, in the web app. The first opening makes the link; opening again keeps it. ' +
    "Each opening records a fingerprint of the pitch in the project's history. The page needs " +
    'a description first (422 `page_needs_description`). Opening an open page changes nothing; ' +
    "a done project's page can't be opened (409 `project_done`).",
  request: { params: ProjectParamsSchema },
  responses: {
    200: pageResponse('The open page.'),
    ...problemResponses(400, 401, 403, 404, 409, 422, 429, 502),
  },
});

const closePage = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/page/close',
  tags: ['Project page'],
  summary: 'Close the project page',
  description:
    'Owners only, in the web app, even once the project is done. The link stops working until ' +
    'the page is opened again. A page never opened is a 409 `page_not_opened`; closing a ' +
    'closed page changes nothing.',
  request: { params: ProjectParamsSchema },
  responses: {
    200: pageResponse('The closed page.'),
    ...problemResponses(400, 401, 403, 404, 409, 429, 502),
  },
});

const rotatePage = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/page/rotate',
  tags: ['Project page'],
  summary: 'Get a new page link',
  description:
    'Owners only, in the web app, even once the project is done. The page gets a new link at ' +
    'once, open or closed, and the old one stops working. A page never opened is a 409 ' +
    '`page_not_opened`.',
  request: { params: ProjectParamsSchema },
  responses: {
    200: pageResponse('The page, with its new link.'),
    ...problemResponses(400, 401, 403, 404, 409, 429, 502),
  },
});

function toPage(page: PageView): z.infer<typeof PitchPageSchema> {
  return {
    status: page.status,
    url: page.url,
    openedAt: page.openedAt?.toISOString() ?? null,
    closedAt: page.closedAt?.toISOString() ?? null,
  };
}

/** The unlisted project page (#90), for its owners. */
export function registerProjectPageRoutes(
  app: OpenAPIHono<AppEnv>,
  pages: ProjectPageService,
): void {
  app.openapi(getPage, async (c) => {
    const page = await pages.get(actorOf(c), c.req.valid('param').projectId);
    return c.json(toPage(page), 200);
  });

  app.openapi(openPage, async (c) => {
    const page = await pages.open(actorOf(c), c.req.valid('param').projectId);
    return c.json(toPage(page), 200);
  });

  app.openapi(closePage, async (c) => {
    const page = await pages.close(actorOf(c), c.req.valid('param').projectId);
    return c.json(toPage(page), 200);
  });

  app.openapi(rotatePage, async (c) => {
    const page = await pages.rotate(actorOf(c), c.req.valid('param').projectId);
    return c.json(toPage(page), 200);
  });
}
