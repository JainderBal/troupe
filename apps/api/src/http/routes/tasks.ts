import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import {
  MAX_BLOCKED_REASON_LENGTH,
  MAX_DELIVERABLE_KEY_LENGTH,
  MAX_LABEL_LENGTH,
  MAX_LABELS,
  MAX_TASK_DESCRIPTION_LENGTH,
  MAX_TASK_TITLE_LENGTH,
  type Task,
  TASK_KINDS,
  TASK_PRIORITIES,
  TASK_STATUSES,
  taskRef,
  UNASSIGNED,
} from '../../domain/tasks.js';
import type { Lane, TaskService } from '../../services/tasks.js';
import { actorOf } from '../middleware/authentication.js';
import { PageQuerySchema, problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';
import {
  ETagHeaderSchema,
  IfMatchHeaderSchema,
  setETag,
  versionFromIfMatch,
} from '../versioning.js';
import { DeliverableSchema, IsoDate, toDeliverable } from './terms.js';

const status = z.enum(TASK_STATUSES).openapi({
  description:
    'Its column: `todo`, `in_progress`, `blocked` (with a reason), `in_review` (its work was ' +
    'submitted) or `done`.',
});

export const TaskSchema = z
  .object({
    id: z.uuid(),
    projectId: z.uuid(),
    number: z.number().int().min(1).openapi({
      description: 'Its number in its project, from 1 and never reused.',
      example: 12,
    }),
    ref: z.string().openapi({
      description:
        'How people and their Claude Code name it, as in `claude "Work on Troupe task T-12"`.',
      example: 'T-12',
    }),
    title: z.string().openapi({ example: 'Cut the trailer' }),
    description: z.string().nullable().openapi({ description: 'Markdown.' }),
    kind: z.enum(TASK_KINDS).openapi({
      description: '`work` makes what was agreed; `ops` is an errand, such as booking a venue.',
    }),
    assigneeId: z.uuid().nullable().openapi({ description: 'A current member, or nobody.' }),
    dueDate: IsoDate.nullable().openapi({ description: "In the project's time zone." }),
    status,
    blockedReason: z
      .string()
      .nullable()
      .openapi({ description: 'What it is waiting for: set exactly while it is blocked.' }),
    doneAt: z.iso
      .datetime()
      .nullable()
      .openapi({ description: 'When it last moved into done: set exactly while it is done.' }),
    priority: z.enum(TASK_PRIORITIES),
    labels: z.array(z.string()).openapi({ example: ['edit'] }),
    rank: z.string().openapi({
      description:
        'Its place in its column: sort a column by rank, then by id, comparing them as plain ' +
        'byte strings (not by locale).',
      example: 'i',
    }),
    deliverableKey: z.string().nullable().openapi({
      description: 'The key of the agreed deliverable it works towards.',
    }),
    requiresReview: z.boolean().openapi({
      description: 'Whether it is done only once its submitted work passes review.',
    }),
    createdBy: z.uuid(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    version: z.number().int().openapi({
      description: 'Also sent as the ETag: send it back in If-Match to change the task.',
      example: 1,
    }),
  })
  .openapi('Task');

const TaskPageSchema = z
  .object({ items: z.array(TaskSchema), nextCursor: z.string().nullable() })
  .openapi('TaskPage');

const AssignedTaskSchema = z
  .object({ task: TaskSchema, projectTitle: z.string().openapi({ example: 'Spring launch' }) })
  .openapi('AssignedTask');

const AssignedTaskPageSchema = z
  .object({ items: z.array(AssignedTaskSchema), nextCursor: z.string().nullable() })
  .openapi('AssignedTaskPage');

const LaneSchema = z
  .object({
    tasks: z.array(TaskSchema).openapi({
      description: 'Your open tasks in the project, soonest due first (undated last).',
    }),
    moreTasks: z.boolean().openapi({
      description: 'Whether you have more open tasks than shown: `/api/v1/me/tasks` lists them.',
    }),
    agreement: z
      .object({ id: z.uuid(), version: z.int() })
      .nullable()
      .openapi({ description: 'The current agreement; null before the terms are agreed.' }),
    deliverables: z
      .array(
        z.object({
          deliverable: DeliverableSchema,
          tasks: z.array(TaskSchema).openapi({
            description: "Everyone's tasks linked to it, in board order, done ones too.",
          }),
        }),
      )
      .openapi({ description: 'What you agreed to deliver, in the agreed order.' }),
  })
  .openapi('Lane');

const title = z.string().openapi({
  description: `Up to ${MAX_TASK_TITLE_LENGTH} characters, on one line.`,
  example: 'Cut the trailer',
});
const fields = {
  description: z
    .string()
    .nullable()
    .openapi({
      description: `Markdown, up to ${MAX_TASK_DESCRIPTION_LENGTH} characters; null removes it.`,
    }),
  kind: z.enum(TASK_KINDS),
  assigneeId: z.uuid().nullable().openapi({ description: 'A current member; null for nobody.' }),
  dueDate: IsoDate.nullable(),
  priority: z.enum(TASK_PRIORITIES),
  labels: z
    .array(z.string())
    .max(100)
    .openapi({
      description: `Up to ${MAX_LABELS}, each up to ${MAX_LABEL_LENGTH} characters; stored lowercase.`,
      example: ['edit'],
    }),
  deliverableKey: z
    .string()
    .max(MAX_DELIVERABLE_KEY_LENGTH * 2)
    .nullable()
    .openapi({ description: 'The key of a deliverable in the current agreement; null unlinks.' }),
  requiresReview: z.boolean().openapi({
    description: 'Only owners turn it off (403 `not_allowed` for members).',
  }),
  blockedReason: z.string().openapi({
    description: `What it waits for, up to ${MAX_BLOCKED_REASON_LENGTH} characters.`,
    example: 'Waiting on the footage',
  }),
};

/** A task's fields as requests send them, for routes that make tasks some other way. */
export { title as taskTitleSchema, fields as taskFieldSchemas };

const NewTaskSchema = z
  .strictObject({
    title,
    description: fields.description.optional(),
    kind: fields.kind.optional(),
    assigneeId: fields.assigneeId.optional(),
    dueDate: fields.dueDate.optional(),
    priority: fields.priority.optional(),
    labels: fields.labels.optional(),
    deliverableKey: fields.deliverableKey.optional(),
    requiresReview: fields.requiresReview.optional(),
    status: status.optional().openapi({
      description:
        'The column it starts in, `todo` when left out. Not `in_review`; `done` only for a task ' +
        'that needs no review; `blocked` needs a reason.',
    }),
    blockedReason: fields.blockedReason.optional(),
  })
  .openapi('NewTask', {
    description: 'Defaults: kind `work`, priority `normal`, no review. It goes last in its column.',
  });

const TaskChangesSchema = z
  .strictObject({
    title: title.optional(),
    description: fields.description.optional(),
    kind: fields.kind.optional(),
    assigneeId: fields.assigneeId.optional(),
    dueDate: fields.dueDate.optional(),
    priority: fields.priority.optional(),
    labels: fields.labels.optional(),
    deliverableKey: fields.deliverableKey.optional(),
    requiresReview: fields.requiresReview.optional(),
    blockedReason: fields.blockedReason.optional().openapi({
      description: 'Only while the task is blocked (409 `task_not_blocked` otherwise).',
    }),
  })
  .refine((changes) => Object.keys(changes).length > 0, {
    message: 'Send at least one field to change.',
  })
  .openapi('TaskChanges', {
    description: 'Fields left out stay as they are. Move a task with `.../move` instead.',
  });

const TaskMoveSchema = z
  .strictObject({
    status,
    afterId: z.uuid().nullable().openapi({
      description: 'The task in that column it goes after; null puts it first.',
    }),
    blockedReason: z
      .string()
      .nullable()
      .optional()
      .openapi({
        description:
          'Needed to move a task into `blocked`; a blocked task moved within its column keeps its ' +
          'reason unless a new one is given. Ignored for other columns.',
      }),
  })
  .openapi('TaskMove');

const ProjectParamsSchema = z.object({
  projectId: z.uuid().openapi({ param: { name: 'projectId', in: 'path' } }),
});

const TaskParamsSchema = ProjectParamsSchema.extend({
  taskId: z.uuid().openapi({ param: { name: 'taskId', in: 'path' } }),
});

const BoardQuerySchema = PageQuerySchema.extend({
  status: status.optional().openapi({ description: 'One column only.' }),
  assigneeId: z
    .union([z.uuid(), z.literal(UNASSIGNED)])
    .optional()
    .openapi({ description: 'Only tasks of this member, or `none` for unassigned ones.' }),
  kind: z.enum(TASK_KINDS).optional(),
  label: z.string().max(100).optional().openapi({ example: 'edit' }),
  dueBefore: IsoDate.optional().openapi({
    description: 'Only tasks due before this date; undated tasks are left out.',
  }),
});

const MyTasksQuerySchema = PageQuerySchema.extend({
  projectId: z.uuid().optional().openapi({ description: 'One project only.' }),
  status: status
    .optional()
    .openapi({ description: 'One status only; every open one if left out.' }),
});

const taskResponse = (description: string) => ({
  description,
  headers: ETagHeaderSchema,
  content: { 'application/json': { schema: TaskSchema } },
});

const createTask = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/tasks',
  tags: ['Tasks'],
  summary: 'Add a task',
  description:
    'Any member may add tasks, on the web (403 `agent_not_allowed` for Claude Code for now). The ' +
    'assignee must be a member and a linked deliverable one of the current agreement ' +
    '(422 `task_invalid`). Send an Idempotency-Key so a retry does not add it twice.',
  request: {
    params: ProjectParamsSchema,
    body: { required: true, content: { 'application/json': { schema: NewTaskSchema } } },
  },
  responses: {
    201: taskResponse('The new task.'),
    ...problemResponses(400, 401, 403, 404, 409, 422, 429, 502),
  },
});

const listTasks = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/tasks',
  tags: ['Tasks'],
  summary: "A project's board",
  description:
    'Tasks in rank order (ties by id), so each column reads top to bottom; filter by `status` ' +
    'to load one column.',
  request: { params: ProjectParamsSchema, query: BoardQuerySchema },
  responses: {
    200: {
      description: 'A page of tasks.',
      content: { 'application/json': { schema: TaskPageSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 422, 429, 502),
  },
});

const getTask = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/tasks/{taskId}',
  tags: ['Tasks'],
  summary: 'A task',
  request: { params: TaskParamsSchema },
  responses: {
    200: taskResponse('The task.'),
    ...problemResponses(400, 401, 403, 404, 429, 502),
  },
});

const updateTask = createRoute({
  method: 'patch',
  path: '/api/v1/projects/{projectId}/tasks/{taskId}',
  tags: ['Tasks'],
  summary: 'Change a task',
  description:
    'Members change the tasks they created or are assigned to; owners any task (403 ' +
    '`not_allowed`). Every rule broken is reported at once (422 `task_invalid`).',
  request: {
    params: TaskParamsSchema,
    headers: IfMatchHeaderSchema,
    body: { required: true, content: { 'application/json': { schema: TaskChangesSchema } } },
  },
  responses: {
    200: taskResponse('The changed task.'),
    ...problemResponses(400, 401, 403, 404, 409, 412, 422, 429, 502),
  },
});

const moveTask = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/tasks/{taskId}/move',
  tags: ['Tasks'],
  summary: 'Move a task',
  description:
    'Puts a task in a column, after another task there (422 `position_invalid` otherwise) or ' +
    'first. Review is not moved by hand: into `in_review` is 409 `submission_required`, out of ' +
    'it 409 `task_in_review`, and to `done` for a task that needs review 409 `review_required`. ' +
    'Into `blocked` needs a reason (422 `blocked_reason_required`).',
  request: {
    params: TaskParamsSchema,
    body: { required: true, content: { 'application/json': { schema: TaskMoveSchema } } },
  },
  responses: {
    200: taskResponse('The task where it now is.'),
    ...problemResponses(400, 401, 403, 404, 409, 422, 429, 502),
  },
});

const deleteTask = createRoute({
  method: 'delete',
  path: '/api/v1/projects/{projectId}/tasks/{taskId}',
  tags: ['Tasks'],
  summary: 'Delete a task',
  description: 'Members delete the tasks they created; owners any task (403 `not_allowed`).',
  request: { params: TaskParamsSchema },
  responses: {
    204: { description: 'The task is gone.' },
    ...problemResponses(400, 401, 403, 404, 409, 429, 502),
  },
});

const listMyTasks = createRoute({
  method: 'get',
  path: '/api/v1/me/tasks',
  tags: ['Tasks'],
  summary: 'My tasks',
  description:
    'The tasks assigned to you across your projects (not the done ones), soonest due first, ' +
    'undated last. Open tasks unless you ask for a status.',
  request: { query: MyTasksQuerySchema },
  responses: {
    200: {
      description: 'A page of your tasks.',
      content: { 'application/json': { schema: AssignedTaskPageSchema } },
    },
    ...problemResponses(400, 401, 422, 429, 502),
  },
});

const getMyLane = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/lanes/me',
  tags: ['Tasks'],
  summary: 'My lane',
  description:
    'Everything in the project that is yours to do: your open tasks, and the deliverables you ' +
    'agreed to with the tasks linked to each.',
  request: { params: ProjectParamsSchema },
  responses: {
    200: {
      description: 'Your lane.',
      content: { 'application/json': { schema: LaneSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 429, 502),
  },
});

export function toTask(task: Task): z.infer<typeof TaskSchema> {
  return {
    ...task,
    ref: taskRef(task),
    labels: [...task.labels],
    doneAt: task.doneAt?.toISOString() ?? null,
    createdAt: task.createdAt.toISOString(),
    updatedAt: task.updatedAt.toISOString(),
  };
}

function toLane(lane: Lane): z.infer<typeof LaneSchema> {
  return {
    tasks: lane.tasks.map(toTask),
    moreTasks: lane.moreTasks,
    agreement: lane.agreement,
    deliverables: lane.deliverables.map(({ deliverable, tasks }) => ({
      deliverable: toDeliverable(deliverable),
      tasks: tasks.map(toTask),
    })),
  };
}

export function registerTaskRoutes(app: OpenAPIHono<AppEnv>, tasks: TaskService): void {
  app.openapi(createTask, async (c) => {
    const { projectId } = c.req.valid('param');
    const task = await tasks.create(actorOf(c), projectId, c.req.valid('json'));
    setETag(c, task.version);
    return c.json(toTask(task), 201);
  });

  app.openapi(listTasks, async (c) => {
    const { projectId } = c.req.valid('param');
    const page = await tasks.list(actorOf(c), projectId, c.req.valid('query'));
    return c.json({ items: page.items.map(toTask), nextCursor: page.nextCursor }, 200);
  });

  app.openapi(getTask, async (c) => {
    const { projectId, taskId } = c.req.valid('param');
    const task = await tasks.get(actorOf(c), projectId, taskId);
    setETag(c, task.version);
    return c.json(toTask(task), 200);
  });

  app.openapi(updateTask, async (c) => {
    const version = versionFromIfMatch(c.req.valid('header')['if-match']);
    const { projectId, taskId } = c.req.valid('param');
    const task = await tasks.update(actorOf(c), projectId, taskId, version, c.req.valid('json'));
    setETag(c, task.version);
    return c.json(toTask(task), 200);
  });

  app.openapi(moveTask, async (c) => {
    const { projectId, taskId } = c.req.valid('param');
    const task = await tasks.move(actorOf(c), projectId, taskId, c.req.valid('json'));
    setETag(c, task.version);
    return c.json(toTask(task), 200);
  });

  app.openapi(deleteTask, async (c) => {
    const { projectId, taskId } = c.req.valid('param');
    await tasks.delete(actorOf(c), projectId, taskId);
    return c.body(null, 204);
  });

  app.openapi(listMyTasks, async (c) => {
    const page = await tasks.listMine(actorOf(c), c.req.valid('query'));
    return c.json(
      {
        items: page.items.map(({ task, projectTitle }) => ({ task: toTask(task), projectTitle })),
        nextCursor: page.nextCursor,
      },
      200,
    );
  });

  app.openapi(getMyLane, async (c) => {
    const lane = await tasks.lane(actorOf(c), c.req.valid('param').projectId);
    return c.json(toLane(lane), 200);
  });
}
