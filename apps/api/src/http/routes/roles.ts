import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import { SUPPORTED_CURRENCIES } from '../../domain/money.js';
import {
  ALL_SHARES_BPS,
  MAX_ROLE_DESCRIPTION_LENGTH,
  MAX_ROLE_LOCATION_LENGTH,
  MAX_ROLE_QUESTION_LENGTH,
  MAX_ROLE_QUESTIONS,
  MAX_ROLE_SLOTS,
  MAX_ROLE_TITLE_LENGTH,
  MAX_ROLES,
  MIN_ROLE_SLOTS,
  ROLE_STATUSES,
  type Role,
} from '../../domain/roles.js';
import type { RoleService } from '../../services/roles.js';
import { actorOf } from '../middleware/authentication.js';
import { problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';
import { IfMatchHeaderSchema, setETag, versionFromIfMatch } from '../versioning.js';

const PAY_DESCRIPTION =
  'What the role offers each person in it, paid at the end from what the project brings in: a ' +
  '`share` in basis points (100 is 1%), a `fixed` amount in cents, or `credit` only. An offer ' +
  'is not yet anyone’s pay: each member’s pay is agreed in the terms.';

export const PaySchema = z
  .discriminatedUnion('kind', [
    z.object({
      kind: z.literal('share'),
      bps: z.number().int().openapi({ example: 1_500 }),
    }),
    z.object({
      kind: z.literal('fixed'),
      cents: z.number().int().openapi({ example: 50_000 }),
      currency: z.enum(SUPPORTED_CURRENCIES).openapi({ example: 'usd' }),
    }),
    z.object({ kind: z.literal('credit') }),
  ])
  .openapi('Pay', { description: PAY_DESCRIPTION });

const PayInputSchema = z
  .discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('share'),
      bps: z
        .number()
        .int()
        .openapi({
          description: `1 to ${ALL_SHARES_BPS}, for each person in the role.`,
          example: 1_500,
        }),
    }),
    z.strictObject({
      kind: z.literal('fixed'),
      cents: z.number().int().openapi({ description: 'Above nothing.', example: 50_000 }),
      currency: z.string().openapi({
        description: `One of ${SUPPORTED_CURRENCIES.join(', ')}.`,
        example: 'usd',
      }),
    }),
    z.strictObject({ kind: z.literal('credit') }),
  ])
  .openapi('PayInput', { description: PAY_DESCRIPTION });

const RoleSchema = z
  .object({
    id: z.uuid(),
    projectId: z.uuid(),
    title: z.string().openapi({ example: 'Editor' }),
    description: z.string().nullable(),
    pay: PaySchema,
    slots: z.number().int().openapi({ description: 'How many people it takes.', example: 1 }),
    adultsOnly: z.boolean().openapi({
      description: 'Only adults may apply. Always true for a paid or in-person role.',
    }),
    inPerson: z.boolean(),
    location: z.string().nullable().openapi({
      description: 'Where the work is: always set for an in-person role.',
      example: 'London',
    }),
    questions: z.array(z.string()).openapi({ description: 'What applicants answer, in order.' }),
    videoRequired: z.boolean().openapi({
      description: 'Whether an application needs a video link.',
    }),
    status: z.enum(ROLE_STATUSES).openapi({
      description: '`open` takes applications and shows on the project page; `closed` does not.',
    }),
    position: z.string().openapi({
      description:
        'Its place among the project’s roles: sort by position, then by id, comparing them as ' +
        'plain strings.',
    }),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    version: z.number().int().openapi({
      description: 'Also sent as the ETag: send it back in If-Match to change the role.',
      example: 1,
    }),
  })
  .openapi('Role');

const RoleListSchema = z.object({ items: z.array(RoleSchema) }).openapi('RoleList');

const title = z.string().openapi({
  description: `Up to ${MAX_ROLE_TITLE_LENGTH} characters, on one line.`,
  example: 'Editor',
});
const description = z
  .string()
  .nullable()
  .openapi({
    description: `Up to ${MAX_ROLE_DESCRIPTION_LENGTH} characters; null removes it.`,
    example: 'Cuts the launch film: ninety seconds, vertical.',
  });
const slots = z
  .number()
  .int()
  .openapi({ description: `${MIN_ROLE_SLOTS} to ${MAX_ROLE_SLOTS}.`, example: 1 });
const adultsOnly = z.boolean().openapi({
  description:
    'A paid or in-person role is for adults only whatever is sent: false there is a 422 ' +
    '`adults_only_required`.',
});
const inPerson = z.boolean().openapi({ description: 'An in-person role needs a location.' });
const location = z
  .string()
  .nullable()
  .openapi({
    description: `Up to ${MAX_ROLE_LOCATION_LENGTH} characters, on one line; null removes it.`,
    example: 'London',
  });
const questions = z.array(z.string()).openapi({
  description: `Up to ${MAX_ROLE_QUESTIONS}, of up to ${MAX_ROLE_QUESTION_LENGTH} characters each.`,
  example: ['What have you edited that you are proud of?'],
});
const videoRequired = z.boolean().openapi({
  description: 'Whether an application needs a video link.',
});

const NewRoleSchema = z
  .strictObject({
    title,
    description: description.optional(),
    pay: PayInputSchema,
    slots: slots.optional(),
    adultsOnly: adultsOnly.optional(),
    inPerson: inPerson.optional(),
    location: location.optional(),
    questions: questions.optional(),
    videoRequired: videoRequired.optional(),
  })
  .openapi('NewRole', {
    description:
      'Left out: one slot, done from anywhere, open to everyone unless it pays, no questions, ' +
      'and a video asked for.',
  });

const RoleChangesSchema = z
  .strictObject({
    title: title.optional(),
    description: description.optional(),
    pay: PayInputSchema.optional(),
    slots: slots.optional(),
    adultsOnly: adultsOnly.optional(),
    inPerson: inPerson.optional(),
    location: location.optional(),
    questions: questions.optional(),
    videoRequired: videoRequired.optional(),
  })
  .refine((changes) => Object.keys(changes).length > 0, {
    message: 'Send at least one field to change.',
  })
  .openapi('RoleChanges', { description: 'Fields left out stay as they are.' });

const RoleMoveSchema = z
  .strictObject({
    afterId: z.uuid().nullable().openapi({
      description: 'The role it goes after; null puts it first.',
    }),
  })
  .openapi('RoleMove');

const ProjectParamsSchema = z.object({
  projectId: z.uuid().openapi({ param: { name: 'projectId', in: 'path' } }),
});
const RoleParamsSchema = ProjectParamsSchema.extend({
  roleId: z.uuid().openapi({ param: { name: 'roleId', in: 'path' } }),
});

function roleResponse(text: string) {
  return { description: text, content: { 'application/json': { schema: RoleSchema } } };
}

const SHARES_RULE =
  `The open roles’ shares, each counted once a slot, add up to at most ${ALL_SHARES_BPS} basis ` +
  'points (422 `shares_over_total`).';

const listRoles = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/roles',
  tags: ['Roles'],
  summary: 'List the roles',
  description:
    'Members, and their Claude Code, read the project’s roles, open and closed, in order.',
  request: { params: ProjectParamsSchema },
  responses: {
    200: {
      description: 'The roles in order.',
      content: { 'application/json': { schema: RoleListSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 429, 502),
  },
});

const createRole = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/roles',
  tags: ['Roles'],
  summary: 'Open a role',
  description:
    'Owners only, in the web app. The role is open, last in the list. Every rule broken is ' +
    `reported at once (422 \`role_invalid\`). ${SHARES_RULE} A project has at most ${MAX_ROLES} ` +
    'roles (409 `too_many_roles`). Send an Idempotency-Key so a retry does not add it twice.',
  request: {
    params: ProjectParamsSchema,
    body: { required: true, content: { 'application/json': { schema: NewRoleSchema } } },
  },
  responses: {
    201: roleResponse('The new role.'),
    ...problemResponses(400, 401, 403, 404, 409, 422, 429, 502),
  },
});

const updateRole = createRoute({
  method: 'patch',
  path: '/api/v1/projects/{projectId}/roles/{roleId}',
  tags: ['Roles'],
  summary: 'Change a role',
  description:
    'Owners only, in the web app, as of the version in If-Match. Every rule broken is reported ' +
    `at once (422 \`role_invalid\`). ${SHARES_RULE}`,
  request: {
    params: RoleParamsSchema,
    headers: IfMatchHeaderSchema,
    body: { required: true, content: { 'application/json': { schema: RoleChangesSchema } } },
  },
  responses: {
    200: roleResponse('The changed role.'),
    ...problemResponses(400, 401, 403, 404, 409, 412, 422, 429, 502),
  },
});

const closeRole = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/roles/{roleId}/close',
  tags: ['Roles'],
  summary: 'Close a role',
  description:
    'Owners only, in the web app. A closed role leaves the project page and takes no ' +
    'applications. Closing a closed role changes nothing.',
  request: { params: RoleParamsSchema },
  responses: {
    200: roleResponse('The closed role.'),
    ...problemResponses(400, 401, 403, 404, 409, 429, 502),
  },
});

const reopenRole = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/roles/{roleId}/reopen',
  tags: ['Roles'],
  summary: 'Reopen a role',
  description: `Owners only, in the web app. ${SHARES_RULE} Reopening an open role changes nothing.`,
  request: { params: RoleParamsSchema },
  responses: {
    200: roleResponse('The open role.'),
    ...problemResponses(400, 401, 403, 404, 409, 422, 429, 502),
  },
});

const moveRole = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/roles/{roleId}/move',
  tags: ['Roles'],
  summary: 'Move a role',
  description:
    'Owners only, in the web app. Puts the role after another of the project’s roles (422 ' +
    '`position_invalid` otherwise), or first.',
  request: {
    params: RoleParamsSchema,
    body: { required: true, content: { 'application/json': { schema: RoleMoveSchema } } },
  },
  responses: {
    200: roleResponse('The role where it now is.'),
    ...problemResponses(400, 401, 403, 404, 409, 422, 429, 502),
  },
});

function toRole(role: Role): z.infer<typeof RoleSchema> {
  return {
    id: role.id,
    projectId: role.projectId,
    title: role.title,
    description: role.description,
    pay: role.pay,
    slots: role.slots,
    adultsOnly: role.adultsOnly,
    inPerson: role.inPerson,
    location: role.location,
    questions: [...role.questions],
    videoRequired: role.videoRequired,
    status: role.status,
    position: role.position,
    createdAt: role.createdAt.toISOString(),
    updatedAt: role.updatedAt.toISOString(),
    version: role.version,
  };
}

/** A project's open roles (#91). */
export function registerRoleRoutes(app: OpenAPIHono<AppEnv>, roles: RoleService): void {
  app.openapi(listRoles, async (c) => {
    const items = await roles.list(actorOf(c), c.req.valid('param').projectId);
    return c.json({ items: items.map(toRole) }, 200);
  });

  app.openapi(createRole, async (c) => {
    const { projectId } = c.req.valid('param');
    const role = await roles.create(actorOf(c), projectId, c.req.valid('json'));
    setETag(c, role.version);
    return c.json(toRole(role), 201);
  });

  app.openapi(updateRole, async (c) => {
    const { projectId, roleId } = c.req.valid('param');
    const version = versionFromIfMatch(c.req.valid('header')['if-match']);
    const role = await roles.update(actorOf(c), projectId, roleId, version, c.req.valid('json'));
    setETag(c, role.version);
    return c.json(toRole(role), 200);
  });

  app.openapi(closeRole, async (c) => {
    const { projectId, roleId } = c.req.valid('param');
    const role = await roles.close(actorOf(c), projectId, roleId);
    setETag(c, role.version);
    return c.json(toRole(role), 200);
  });

  app.openapi(reopenRole, async (c) => {
    const { projectId, roleId } = c.req.valid('param');
    const role = await roles.reopen(actorOf(c), projectId, roleId);
    setETag(c, role.version);
    return c.json(toRole(role), 200);
  });

  app.openapi(moveRole, async (c) => {
    const { projectId, roleId } = c.req.valid('param');
    const role = await roles.move(actorOf(c), projectId, roleId, c.req.valid('json').afterId);
    setETag(c, role.version);
    return c.json(toRole(role), 200);
  });
}
