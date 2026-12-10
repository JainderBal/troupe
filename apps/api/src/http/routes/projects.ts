import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import { ACTIONS } from '../../domain/policies.js';
import {
  MAX_PITCH_VIDEO_URL_LENGTH,
  MAX_PROJECT_DESCRIPTION_LENGTH,
  MAX_PROJECT_PLAN_LENGTH,
  MAX_PROJECT_TITLE_LENGTH,
  PROJECT_STATUSES,
  ROLES,
} from '../../domain/projects.js';
import type { LifecycleService } from '../../services/lifecycle.js';
import type { ProjectService, ProjectView } from '../../services/projects.js';
import { actorOf } from '../middleware/authentication.js';
import { PageQuerySchema, problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';
import {
  ETagHeaderSchema,
  IfMatchHeaderSchema,
  setETag,
  versionFromIfMatch,
} from '../versioning.js';

const ProjectSchema = z
  .object({
    id: z.uuid(),
    title: z.string().openapi({ example: 'Spring launch' }),
    description: z
      .string()
      .nullable()
      .openapi({
        description:
          'Public: anyone with the project page link reads it, next to the pitch video. As much ' +
          'of the idea as the organizer wants to share.',
      }),
    pitchVideoUrl: z.string().nullable().openapi({
      description: "The organizer's pitch video: an https link. Troupe never stores the video.",
      example: 'https://www.youtube.com/watch?v=abc123',
    }),
    plan: z
      .string()
      .nullable()
      .openapi({
        description:
          'Private: the whole idea and how the team makes it, for members only. Null for someone ' +
          'still joining (#94), who sees it once terms that include them are agreed.',
      }),
    timezone: z.string().openapi({
      description: "IANA time zone for the project's dates.",
      example: 'Europe/London',
    }),
    status: z.enum(PROJECT_STATUSES).openapi({
      description:
        '`forming` while the creators agree on terms, `active` once an owner starts the work ' +
        'under an agreement, `done` once an owner completes it, and `cancelled` once a funded ' +
        'project that will not ship is cancelled (#99). Done and cancelled projects are read-only.',
    }),
    activatedAt: z.iso.datetime().nullable().openapi({ description: 'When it became active.' }),
    completedAt: z.iso.datetime().nullable().openapi({ description: 'When it was completed.' }),
    cancelledAt: z.iso.datetime().nullable().openapi({
      description: 'When it was cancelled (#99): a funded project that will not ship.',
    }),
    createdBy: z.uuid(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    version: z.number().int().openapi({
      description: 'Also sent as the ETag: send it back in If-Match to change the project.',
      example: 1,
    }),
    role: z.enum(ROLES).openapi({ description: "The signed-in user's role in the project." }),
  })
  .openapi('Project');

const ProjectPageSchema = z
  .object({ items: z.array(ProjectSchema), nextCursor: z.string().nullable() })
  .openapi('ProjectPage');

const title = z.string().openapi({
  description: `Up to ${MAX_PROJECT_TITLE_LENGTH} characters, on one line.`,
  example: 'Spring launch',
});
const description = z
  .string()
  .nullable()
  .openapi({
    description:
      `Up to ${MAX_PROJECT_DESCRIPTION_LENGTH} characters of Markdown, public on the project ` +
      'page; null removes it.',
    example: 'A short film about engines, shot on two channels at once.',
  });
const pitchVideoUrl = z
  .string()
  .nullable()
  .openapi({
    description: `An https link of up to ${MAX_PITCH_VIDEO_URL_LENGTH} characters; null removes it.`,
    example: 'https://www.youtube.com/watch?v=abc123',
  });
const plan = z
  .string()
  .nullable()
  .openapi({
    description: `Up to ${MAX_PROJECT_PLAN_LENGTH} characters, for members only; null removes it.`,
    example: 'Week one: scripts. Week two: shoot on both channels.',
  });
const timezone = z.string().openapi({
  description: 'An IANA time zone name.',
  example: 'Europe/London',
});

const NewProjectSchema = z
  .strictObject({
    title,
    description: description.optional(),
    pitchVideoUrl: pitchVideoUrl.optional(),
    plan: plan.optional(),
    timezone: timezone.optional(),
  })
  .openapi('NewProject', {
    description: "The time zone defaults to the creator's own.",
  });

const ProjectChangesSchema = z
  .strictObject({
    title: title.optional(),
    description: description.optional(),
    pitchVideoUrl: pitchVideoUrl.optional(),
    plan: plan.optional(),
    timezone: timezone.optional(),
  })
  .refine((changes) => Object.keys(changes).length > 0, {
    message: 'Send at least one field to change.',
  })
  .openapi('ProjectChanges', { description: 'Fields left out stay as they are.' });

const PermissionsSchema = z
  .object({
    role: z.enum(ROLES),
    actions: z.array(z.enum(ACTIONS)).openapi({
      description: 'Allowed on the project as a whole.',
      example: ['project.read', 'invite.suggest'],
    }),
    ownActions: z.array(z.enum(ACTIONS)).openapi({
      description: 'Allowed only on items the signed-in user created or is assigned to.',
      example: [],
    }),
  })
  .openapi('ProjectPermissions');

const ProjectParamsSchema = z.object({
  projectId: z.uuid().openapi({ param: { name: 'projectId', in: 'path' } }),
});

const ProjectListQuerySchema = PageQuerySchema.extend({
  status: z
    .enum(PROJECT_STATUSES)
    .optional()
    .openapi({ description: 'Only projects in this state.' }),
});

const projectResponse = (description: string) => ({
  description,
  headers: ETagHeaderSchema,
  content: { 'application/json': { schema: ProjectSchema } },
});

const createProject = createRoute({
  method: 'post',
  path: '/api/v1/projects',
  tags: ['Projects'],
  summary: 'Create a project',
  description:
    'Creates a forming project with the signed-in user as its owner. Send an Idempotency-Key ' +
    'so a retried request does not create a second project.',
  request: {
    body: { required: true, content: { 'application/json': { schema: NewProjectSchema } } },
  },
  responses: {
    201: projectResponse('The new project.'),
    ...problemResponses(400, 401, 403, 409, 422, 429, 502),
  },
});

const listProjects = createRoute({
  method: 'get',
  path: '/api/v1/projects',
  tags: ['Projects'],
  summary: 'List your projects',
  description: "The signed-in user's projects, newest first.",
  request: { query: ProjectListQuerySchema },
  responses: {
    200: {
      description: 'A page of projects.',
      content: { 'application/json': { schema: ProjectPageSchema } },
    },
    ...problemResponses(400, 401, 422, 429, 502),
  },
});

const getProject = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}',
  tags: ['Projects'],
  summary: 'Get a project',
  description: 'Members only: to anyone else a project is a 404, as if it did not exist.',
  request: { params: ProjectParamsSchema },
  responses: {
    200: projectResponse('The project.'),
    ...problemResponses(400, 401, 404, 429, 502),
  },
});

const updateProject = createRoute({
  method: 'patch',
  path: '/api/v1/projects/{projectId}',
  tags: ['Projects'],
  summary: 'Change a project',
  description:
    'Owners only (403 `not_allowed` for members). A done project no longer changes (409 ' +
    '`project_done`). Every rule broken is reported at once (422 `project_invalid`).',
  request: {
    params: ProjectParamsSchema,
    headers: IfMatchHeaderSchema,
    body: { required: true, content: { 'application/json': { schema: ProjectChangesSchema } } },
  },
  responses: {
    200: projectResponse('The changed project.'),
    ...problemResponses(400, 401, 403, 404, 409, 412, 422, 429, 502),
  },
});

const deleteProject = createRoute({
  method: 'delete',
  path: '/api/v1/projects/{projectId}',
  tags: ['Projects'],
  summary: 'Delete a project',
  description:
    'Owners only, and only while the project is forming (409 `project_not_forming`) with ' +
    'nobody else in it (409 `project_has_members`). Later projects are completed instead.',
  request: { params: ProjectParamsSchema },
  responses: {
    204: { description: 'The project is gone.' },
    ...problemResponses(400, 401, 403, 404, 409, 429, 502),
  },
});

const getPermissions = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/permissions',
  tags: ['Projects'],
  summary: 'What you may do in a project',
  description:
    "The signed-in user's role and the actions it allows right now, so the web app can show " +
    'only the controls that will work. The server checks every request regardless.',
  request: { params: ProjectParamsSchema },
  responses: {
    200: {
      description: 'The role and allowed actions.',
      content: { 'application/json': { schema: PermissionsSchema } },
    },
    ...problemResponses(400, 401, 404, 429, 502),
  },
});

const activateProject = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/activate',
  tags: ['Projects'],
  summary: 'Start the work',
  description:
    'Owners only. A forming project becomes active under its current agreement: it needs one ' +
    '(409 `agreement_missing`) and at least two members (409 `too_few_members`). Activating an ' +
    'active project is a 409 `project_active`. Web app only.',
  request: { params: ProjectParamsSchema },
  responses: {
    200: projectResponse('The active project.'),
    ...problemResponses(400, 401, 403, 404, 409, 429, 502),
  },
});

const completeProject = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/complete',
  tags: ['Projects'],
  summary: 'Finish the project',
  description:
    'Owners only. An active project becomes done, and read-only from then on apart from money ' +
    'and privacy requests; an open terms proposal is cancelled. Completing a forming project is ' +
    'a 409 `project_forming`. Web app only.',
  request: { params: ProjectParamsSchema },
  responses: {
    200: projectResponse('The done project.'),
    ...problemResponses(400, 401, 403, 404, 409, 429, 502),
  },
});

function toProject({ project, role }: ProjectView): z.infer<typeof ProjectSchema> {
  return {
    id: project.id,
    title: project.title,
    description: project.description,
    pitchVideoUrl: project.pitchVideoUrl,
    plan: project.plan,
    timezone: project.timezone,
    status: project.status,
    activatedAt: project.activatedAt?.toISOString() ?? null,
    completedAt: project.completedAt?.toISOString() ?? null,
    cancelledAt: project.cancelledAt?.toISOString() ?? null,
    createdBy: project.createdBy,
    createdAt: project.createdAt.toISOString(),
    updatedAt: project.updatedAt.toISOString(),
    version: project.version,
    role,
  };
}

export function registerProjectRoutes(app: OpenAPIHono<AppEnv>, projects: ProjectService): void {
  app.openapi(createProject, async (c) => {
    const view = await projects.create(actorOf(c), c.req.valid('json'));
    setETag(c, view.project.version);
    return c.json(toProject(view), 201);
  });

  app.openapi(listProjects, async (c) => {
    const page = await projects.list(actorOf(c), c.req.valid('query'));
    return c.json({ items: page.items.map(toProject), nextCursor: page.nextCursor }, 200);
  });

  app.openapi(getProject, async (c) => {
    const view = await projects.get(actorOf(c), c.req.valid('param').projectId);
    setETag(c, view.project.version);
    return c.json(toProject(view), 200);
  });

  app.openapi(updateProject, async (c) => {
    const version = versionFromIfMatch(c.req.valid('header')['if-match']);
    const { projectId } = c.req.valid('param');
    const view = await projects.update(actorOf(c), projectId, version, c.req.valid('json'));
    setETag(c, view.project.version);
    return c.json(toProject(view), 200);
  });

  app.openapi(deleteProject, async (c) => {
    await projects.delete(actorOf(c), c.req.valid('param').projectId);
    return c.body(null, 204);
  });

  app.openapi(getPermissions, async (c) => {
    const permissions = await projects.permissions(actorOf(c), c.req.valid('param').projectId);
    return c.json(
      {
        role: permissions.role,
        actions: [...permissions.actions],
        ownActions: [...permissions.ownActions],
      },
      200,
    );
  });
}

export function registerLifecycleRoutes(
  app: OpenAPIHono<AppEnv>,
  lifecycle: LifecycleService,
): void {
  app.openapi(activateProject, async (c) => {
    const view = await lifecycle.activate(actorOf(c), c.req.valid('param').projectId);
    setETag(c, view.project.version);
    return c.json(toProject(view), 200);
  });

  app.openapi(completeProject, async (c) => {
    const view = await lifecycle.complete(actorOf(c), c.req.valid('param').projectId);
    setETag(c, view.project.version);
    return c.json(toProject(view), 200);
  });
}
