import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import {
  type ChecklistItem,
  MAX_BUDGET_NOTE_LENGTH,
  MAX_CHECKLIST_ITEMS,
  MAX_CHECKLIST_TEXT_LENGTH,
  MAX_VENDOR_NAME_LENGTH,
  MAX_VENDOR_PHONE_LENGTH,
  OPS_CATEGORIES,
} from '../../domain/ops.js';
import { MAX_URL_LENGTH } from '../../domain/urls.js';
import type { OpsService, TaskOps } from '../../services/ops.js';
import { actorOf } from '../middleware/authentication.js';
import { problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';
import {
  ETagHeaderSchema,
  IfMatchHeaderSchema,
  setETag,
  versionFromIfMatch,
} from '../versioning.js';

const category = z.enum(OPS_CATEGORIES).openapi({
  description: 'What kind of errand it is.',
  example: 'venue',
});

const VendorContactSchema = z
  .object({
    name: z.string().nullable().openapi({ example: 'The Old Mill' }),
    email: z.string().nullable().openapi({ description: 'Lowercased.' }),
    phone: z.string().nullable().openapi({ example: '+44 20 7946 0958' }),
    url: z
      .string()
      .nullable()
      .openapi({ description: 'Their site or booking page: always https.' }),
  })
  .openapi('VendorContact', { description: 'How to reach the vendor. Only members see it.' });

const ChecklistItemSchema = z
  .object({
    id: z.uuid(),
    projectId: z.uuid(),
    taskId: z.uuid(),
    text: z.string().openapi({ example: 'Call three venues' }),
    done: z.boolean(),
    doneBy: z.uuid().nullable().openapi({
      description: 'Who checked it off: set exactly while it is done.',
    }),
    doneAt: z.iso.datetime().nullable().openapi({ description: 'When it was checked off.' }),
    assigneeId: z.uuid().nullable().openapi({ description: 'A current member, or nobody.' }),
    rank: z.string().openapi({
      description:
        'Its place in the checklist: sort by rank, then by id, comparing them as plain byte ' +
        'strings (not by locale).',
      example: 'i',
    }),
    createdBy: z.uuid(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    version: z.number().int().openapi({
      description: 'Also sent as the ETag: send it back in If-Match to change the item.',
      example: 1,
    }),
  })
  .openapi('ChecklistItem');

const TaskOpsSchema = z
  .object({
    taskId: z.uuid(),
    taskVersion: z.number().int().openapi({
      description:
        "The task's version, also sent as the ETag: send it back in If-Match to set the details.",
      example: 2,
    }),
    category: category.nullable(),
    vendor: VendorContactSchema.nullable(),
    budgetNote: z.string().nullable().openapi({
      description:
        'What it may cost, in words. Information only: money moves through shared costs.',
    }),
    updatedBy: z.uuid().nullable().openapi({
      description: 'Who last set the details; null while nobody has.',
    }),
    updatedAt: z.iso.datetime().nullable(),
    checklist: z.array(ChecklistItemSchema).openapi({
      description: `In order: at most ${MAX_CHECKLIST_ITEMS} items.`,
    }),
  })
  .openapi('TaskOps', { description: "An ops task's details and checklist." });

const OpsDetailsSchema = z
  .strictObject({
    category: category.nullable(),
    vendor: z
      .strictObject({
        name: z
          .string()
          .nullable()
          .optional()
          .openapi({ description: `Up to ${MAX_VENDOR_NAME_LENGTH} characters, on one line.` }),
        email: z.string().nullable().optional().openapi({ example: 'bookings@oldmill.example' }),
        phone: z
          .string()
          .nullable()
          .optional()
          .openapi({
            description:
              `Up to ${MAX_VENDOR_PHONE_LENGTH} characters: digits, spaces, + ( ) . - and an ` +
              'extension (`ext. 12`).',
            example: '+44 20 7946 0958',
          }),
        url: z
          .string()
          .nullable()
          .optional()
          .openapi({ description: `An https link, up to ${MAX_URL_LENGTH} characters.` }),
      })
      .nullable()
      .openapi({ description: 'Details left out, null or blank are none.' }),
    budgetNote: z
      .string()
      .nullable()
      .openapi({
        description: `Up to ${MAX_BUDGET_NOTE_LENGTH} characters; line breaks are kept.`,
        example: 'Up to £800, shared through costs.',
      }),
  })
  .openapi('OpsDetails', {
    description: 'Replaces the details whole: null (or a blank) for any part that says nothing.',
  });

const itemText = z.string().openapi({
  description: `Up to ${MAX_CHECKLIST_TEXT_LENGTH} characters, on one line.`,
  example: 'Call three venues',
});
const itemAssignee = z.uuid().nullable().openapi({ description: 'A current member, or nobody.' });

const NewChecklistItemSchema = z
  .strictObject({ text: itemText, assigneeId: itemAssignee.optional() })
  .openapi('NewChecklistItem', { description: 'It goes last in the checklist, not yet done.' });

const ChecklistItemChangesSchema = z
  .strictObject({
    text: itemText.optional(),
    done: z
      .boolean()
      .optional()
      .openapi({
        description:
          'Checking it off records who and when. Whoever the item is assigned to may change this ' +
          'on its own.',
      }),
    assigneeId: itemAssignee.optional(),
  })
  .refine((changes) => Object.keys(changes).length > 0, {
    message: 'Send at least one field to change.',
  })
  .openapi('ChecklistItemChanges', { description: 'Fields left out stay as they are.' });

const ChecklistItemMoveSchema = z
  .strictObject({
    afterId: z.uuid().nullable().openapi({
      description: 'The item of the same checklist it goes after; null puts it first.',
    }),
  })
  .openapi('ChecklistItemMove');

const TaskParamsSchema = z.object({
  projectId: z.uuid().openapi({ param: { name: 'projectId', in: 'path' } }),
  taskId: z.uuid().openapi({ param: { name: 'taskId', in: 'path' } }),
});

const ItemParamsSchema = TaskParamsSchema.extend({
  itemId: z.uuid().openapi({ param: { name: 'itemId', in: 'path' } }),
});

const opsResponse = (description: string) => ({
  description,
  headers: ETagHeaderSchema,
  content: { 'application/json': { schema: TaskOpsSchema } },
});

const itemResponse = (description: string) => ({
  description,
  headers: ETagHeaderSchema,
  content: { 'application/json': { schema: ChecklistItemSchema } },
});

const NOT_OPS = 'Only ops tasks have details and a checklist (409 `task_not_ops`).';
const WHO =
  'Whoever may change the task (its creator, its assignee, owners; 403 `not_allowed` for others).';

const getOps = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/tasks/{taskId}/ops',
  tags: ['Tasks'],
  summary: "An ops task's details",
  description: `The details and checklist, to members only. ${NOT_OPS}`,
  request: { params: TaskParamsSchema },
  responses: {
    200: opsResponse("The details, with the task's version as the ETag."),
    ...problemResponses(400, 401, 403, 404, 409, 429, 502),
  },
});

const setOps = createRoute({
  method: 'put',
  path: '/api/v1/projects/{projectId}/tasks/{taskId}/ops',
  tags: ['Tasks'],
  summary: "Set an ops task's details",
  description:
    `${WHO} The details are part of the task, so they are set against its version (If-Match) ` +
    `and make a new version of it. Every rule broken is reported at once (422 \`ops_invalid\`). ` +
    NOT_OPS,
  request: {
    params: TaskParamsSchema,
    headers: IfMatchHeaderSchema,
    body: { required: true, content: { 'application/json': { schema: OpsDetailsSchema } } },
  },
  responses: {
    200: opsResponse("The details as set, with the task's new version as the ETag."),
    ...problemResponses(400, 401, 403, 404, 409, 412, 422, 429, 502),
  },
});

const addItem = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/tasks/{taskId}/checklist',
  tags: ['Tasks'],
  summary: 'Add a checklist item',
  description:
    `${WHO} The assignee must be a member (422 \`not_a_member\`). A checklist holds at most ` +
    `${MAX_CHECKLIST_ITEMS} items (409 \`checklist_full\`). ${NOT_OPS} Send an Idempotency-Key ` +
    'so a retry does not add it twice.',
  request: {
    params: TaskParamsSchema,
    body: { required: true, content: { 'application/json': { schema: NewChecklistItemSchema } } },
  },
  responses: {
    201: itemResponse('The new item, last in the checklist.'),
    ...problemResponses(400, 401, 403, 404, 409, 422, 429, 502),
  },
});

const changeItem = createRoute({
  method: 'patch',
  path: '/api/v1/projects/{projectId}/tasks/{taskId}/checklist/{itemId}',
  tags: ['Tasks'],
  summary: 'Change a checklist item',
  description: `${WHO} Whoever the item is assigned to may also check it off and back. ${NOT_OPS}`,
  request: {
    params: ItemParamsSchema,
    headers: IfMatchHeaderSchema,
    body: {
      required: true,
      content: { 'application/json': { schema: ChecklistItemChangesSchema } },
    },
  },
  responses: {
    200: itemResponse('The changed item.'),
    ...problemResponses(400, 401, 403, 404, 409, 412, 422, 429, 502),
  },
});

const moveItem = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/tasks/{taskId}/checklist/{itemId}/move',
  tags: ['Tasks'],
  summary: 'Move a checklist item',
  description:
    `${WHO} Puts the item after another item of the same checklist (422 \`position_invalid\` ` +
    `otherwise) or first. ${NOT_OPS}`,
  request: {
    params: ItemParamsSchema,
    body: { required: true, content: { 'application/json': { schema: ChecklistItemMoveSchema } } },
  },
  responses: {
    200: itemResponse('The item in its new place.'),
    ...problemResponses(400, 401, 403, 404, 409, 422, 429, 502),
  },
});

const deleteItem = createRoute({
  method: 'delete',
  path: '/api/v1/projects/{projectId}/tasks/{taskId}/checklist/{itemId}',
  tags: ['Tasks'],
  summary: 'Delete a checklist item',
  description: `${WHO} ${NOT_OPS}`,
  request: { params: ItemParamsSchema },
  responses: {
    204: { description: 'The item is gone.' },
    ...problemResponses(400, 401, 403, 404, 409, 429, 502),
  },
});

function toItem(item: ChecklistItem): z.infer<typeof ChecklistItemSchema> {
  return {
    ...item,
    doneAt: item.doneAt?.toISOString() ?? null,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
  };
}

function toOps({ task, details, checklist }: TaskOps): z.infer<typeof TaskOpsSchema> {
  return {
    taskId: task.id,
    taskVersion: task.version,
    category: details?.category ?? null,
    vendor: details?.vendor ?? null,
    budgetNote: details?.budgetNote ?? null,
    updatedBy: details?.updatedBy ?? null,
    updatedAt: details?.updatedAt.toISOString() ?? null,
    checklist: checklist.map(toItem),
  };
}

export function registerOpsRoutes(app: OpenAPIHono<AppEnv>, ops: OpsService): void {
  app.openapi(getOps, async (c) => {
    const { projectId, taskId } = c.req.valid('param');
    const result = await ops.get(actorOf(c), projectId, taskId);
    setETag(c, result.task.version);
    return c.json(toOps(result), 200);
  });

  app.openapi(setOps, async (c) => {
    const version = versionFromIfMatch(c.req.valid('header')['if-match']);
    const { projectId, taskId } = c.req.valid('param');
    const result = await ops.setDetails(
      actorOf(c),
      projectId,
      taskId,
      version,
      c.req.valid('json'),
    );
    setETag(c, result.task.version);
    return c.json(toOps(result), 200);
  });

  app.openapi(addItem, async (c) => {
    const { projectId, taskId } = c.req.valid('param');
    const item = await ops.addItem(actorOf(c), projectId, taskId, c.req.valid('json'));
    setETag(c, item.version);
    return c.json(toItem(item), 201);
  });

  app.openapi(changeItem, async (c) => {
    const version = versionFromIfMatch(c.req.valid('header')['if-match']);
    const { projectId, taskId, itemId } = c.req.valid('param');
    const item = await ops.changeItem(
      actorOf(c),
      projectId,
      taskId,
      itemId,
      version,
      c.req.valid('json'),
    );
    setETag(c, item.version);
    return c.json(toItem(item), 200);
  });

  app.openapi(moveItem, async (c) => {
    const { projectId, taskId, itemId } = c.req.valid('param');
    const item = await ops.moveItem(actorOf(c), projectId, taskId, itemId, c.req.valid('json'));
    setETag(c, item.version);
    return c.json(toItem(item), 200);
  });

  app.openapi(deleteItem, async (c) => {
    const { projectId, taskId, itemId } = c.req.valid('param');
    await ops.deleteItem(actorOf(c), projectId, taskId, itemId);
    return c.body(null, 204);
  });
}
