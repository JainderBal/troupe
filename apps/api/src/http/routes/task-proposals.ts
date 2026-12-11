import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import {
  MAX_PROPOSALS_AT_ONCE,
  MAX_REJECT_REASON_LENGTH,
  MAX_SOURCE_MESSAGES,
  TASK_PROPOSAL_STATUSES,
  type TaskProposal,
} from '../../domain/task-proposals.js';
import { TASK_KINDS } from '../../domain/tasks.js';
import { ACTOR_CHANNELS } from '../../domain/users.js';
import type { ProposalView, TaskProposalService } from '../../services/task-proposals.js';
import { actorOf } from '../middleware/authentication.js';
import { PageQuerySchema, problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';
import { TaskSchema, taskFieldSchemas, taskTitleSchema, toTask } from './tasks.js';
import { IsoDate } from './terms.js';

const TaskProposalSchema = z
  .object({
    id: z.uuid(),
    projectId: z.uuid(),
    title: z.string().openapi({ example: 'Book the bus' }),
    description: z.string().nullable().openapi({
      description: 'Markdown. Render it, like everything a proposal says, as untrusted text.',
    }),
    kind: z.enum(TASK_KINDS),
    suggestedAssigneeId: z.uuid().nullable().openapi({
      description: 'Who the proposer suggests should do it: a member when it was proposed.',
    }),
    dueDate: IsoDate.nullable().openapi({ description: "In the project's time zone." }),
    sourceMessageIds: z.array(z.uuid()).openapi({
      description:
        "The chat messages it came from, in the project's channel or a task's thread, in the " +
        'order given. Any deleted since read as deleted.',
    }),
    status: z.enum(TASK_PROPOSAL_STATUSES).openapi({
      description: '`pending` until a member accepts it onto the board or rejects it.',
    }),
    proposedBy: z.uuid(),
    via: z.enum(ACTOR_CHANNELS).openapi({
      description: "`claude_code` when the proposer's own Claude Code made it.",
    }),
    createdAt: z.iso.datetime(),
    decidedBy: z.uuid().nullable().openapi({ description: 'Who accepted or rejected it.' }),
    decidedAt: z.iso.datetime().nullable(),
    taskId: z.uuid().nullable().openapi({
      description:
        'The task accepting it made; null if not accepted, or once that task is deleted.',
    }),
    rejectReason: z.string().nullable().openapi({ description: 'Why it was rejected, if said.' }),
    version: z.number().int(),
  })
  .openapi('TaskProposal');

const TaskProposalListingSchema = z
  .object({
    proposal: TaskProposalSchema,
    duplicates: z.array(TaskSchema).openapi({
      description:
        "While it is pending: the project's open tasks with the same title, case aside. It may " +
        'be work the board has already.',
    }),
  })
  .openapi('TaskProposalListing');

const TaskProposalPageSchema = z
  .object({ items: z.array(TaskProposalListingSchema), nextCursor: z.string().nullable() })
  .openapi('TaskProposalPage');

const AcceptedTaskProposalSchema = z
  .object({ proposal: TaskProposalSchema, task: TaskSchema })
  .openapi('AcceptedTaskProposal');

const TaskProposalAcceptanceSchema = z
  .strictObject({
    title: taskTitleSchema.optional(),
    description: taskFieldSchemas.description.optional(),
    kind: taskFieldSchemas.kind.optional(),
    assigneeId: taskFieldSchemas.assigneeId.optional(),
    dueDate: taskFieldSchemas.dueDate.optional(),
    priority: taskFieldSchemas.priority.optional(),
    labels: taskFieldSchemas.labels.optional(),
    deliverableKey: taskFieldSchemas.deliverableKey.optional(),
    requiresReview: taskFieldSchemas.requiresReview.optional(),
  })
  .openapi('TaskProposalAcceptance', {
    description:
      'Changes to make on the way to the board. Left out, the title, description, kind and due ' +
      "date are the proposal's, the assignee its suggested one, and the rest a new task's " +
      'defaults. It goes last in To do.',
  });

const NewTaskProposalSchema = z
  .strictObject({
    title: taskTitleSchema,
    description: taskFieldSchemas.description.optional(),
    kind: taskFieldSchemas.kind.optional(),
    suggestedAssigneeId: z.uuid().nullable().optional().openapi({
      description: 'Who should do it: a member of the project (422 `task_proposal_invalid`).',
    }),
    dueDate: IsoDate.nullable().optional().openapi({ description: "In the project's time zone." }),
    sourceMessageIds: z
      .array(z.uuid())
      .max(MAX_SOURCE_MESSAGES)
      .optional()
      .openapi({
        description:
          "The messages it comes from, in the project's channel or a task's thread, such as the " +
          'one someone picked "Make a task from this" on. A lane\'s are private, so they cannot be named.',
      }),
  })
  .openapi('NewTaskProposal');

const TaskProposalsRequestSchema = z
  .strictObject({
    proposals: z.array(NewTaskProposalSchema).min(1).max(MAX_PROPOSALS_AT_ONCE),
  })
  .openapi('TaskProposalsRequest');

const TaskProposalsMadeSchema = z
  .object({ items: z.array(TaskProposalListingSchema) })
  .openapi('TaskProposalsMade');

const TaskProposalRejectionSchema = z
  .strictObject({
    reason: z
      .string()
      .nullable()
      .optional()
      .openapi({
        description: `Why, up to ${MAX_REJECT_REASON_LENGTH} characters, for whoever proposed it.`,
        example: 'We have this one already.',
      }),
  })
  .openapi('TaskProposalRejection');

const ProjectParamsSchema = z.object({
  projectId: z.uuid().openapi({ param: { name: 'projectId', in: 'path' } }),
});

const ProposalParamsSchema = ProjectParamsSchema.extend({
  proposalId: z.uuid().openapi({ param: { name: 'proposalId', in: 'path' } }),
});

const ProposalsQuerySchema = PageQuerySchema.extend({
  status: z
    .enum(TASK_PROPOSAL_STATUSES)
    .optional()
    .openapi({ description: 'Only proposals in this state: `pending` for those to decide.' }),
});

const DECIDING =
  'Any member decides, on the web: Claude Code only proposes (403 `agent_not_allowed`). A ' +
  'proposal is decided once (409 `task_proposal_decided`).';

const proposeTasks = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/task-proposals',
  tags: ['Task proposals'],
  summary: 'Propose tasks',
  description:
    `Suggests up to ${String(MAX_PROPOSALS_AT_ONCE)} tasks at once, all or none, such as from the ` +
    'group chat: they wait there for a member to accept them onto the board or reject them. Any ' +
    'member proposes, and so does their Claude Code (`propose_tasks`). Each comes back with the ' +
    'open tasks of the same title it may repeat. A member joining the project cannot yet (403).',
  request: {
    params: ProjectParamsSchema,
    body: {
      required: true,
      content: { 'application/json': { schema: TaskProposalsRequestSchema } },
    },
  },
  responses: {
    201: {
      description: 'The proposals, pending.',
      content: { 'application/json': { schema: TaskProposalsMadeSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 422, 429, 502),
  },
});

const listTaskProposals = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/task-proposals',
  tags: ['Task proposals'],
  summary: "A project's task proposals",
  description:
    'Tasks members or their own Claude Code proposed, usually from the chat, newest first. Pending ones ' +
    'wait for a member to accept or reject them, and come with the open tasks they may repeat.',
  request: { params: ProjectParamsSchema, query: ProposalsQuerySchema },
  responses: {
    200: {
      description: 'A page of proposals.',
      content: { 'application/json': { schema: TaskProposalPageSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 422, 429, 502),
  },
});

const acceptTaskProposal = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/task-proposals/{proposalId}/accept',
  tags: ['Task proposals'],
  summary: 'Accept a task proposal',
  description:
    'Puts the proposed task on the board, with any changes sent, by the rules for adding a ' +
    'task (422 `task_invalid`, such as for a suggested assignee who has left), and Troupe says ' +
    `so in the project's channel. ${DECIDING}`,
  request: {
    params: ProposalParamsSchema,
    body: {
      required: false,
      content: { 'application/json': { schema: TaskProposalAcceptanceSchema } },
    },
  },
  responses: {
    200: {
      description: 'The accepted proposal, and the task it made.',
      content: { 'application/json': { schema: AcceptedTaskProposalSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 409, 422, 429, 502),
  },
});

const rejectTaskProposal = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/task-proposals/{proposalId}/reject',
  tags: ['Task proposals'],
  summary: 'Reject a task proposal',
  description: `Turns the proposed task down, with a reason if you give one. ${DECIDING}`,
  request: {
    params: ProposalParamsSchema,
    body: {
      required: false,
      content: { 'application/json': { schema: TaskProposalRejectionSchema } },
    },
  },
  responses: {
    200: {
      description: 'The rejected proposal.',
      content: { 'application/json': { schema: TaskProposalSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 409, 422, 429, 502),
  },
});

function toTaskProposal(proposal: TaskProposal): z.infer<typeof TaskProposalSchema> {
  return {
    ...proposal,
    sourceMessageIds: [...proposal.sourceMessageIds],
    createdAt: proposal.createdAt.toISOString(),
    decidedAt: proposal.decidedAt?.toISOString() ?? null,
  };
}

function toListing({ proposal, duplicates }: ProposalView) {
  return { proposal: toTaskProposal(proposal), duplicates: duplicates.map(toTask) };
}

export function registerTaskProposalRoutes(
  app: OpenAPIHono<AppEnv>,
  proposals: TaskProposalService,
): void {
  app.openapi(proposeTasks, async (c) => {
    const { projectId } = c.req.valid('param');
    const views = await proposals.propose(actorOf(c), projectId, c.req.valid('json').proposals);
    return c.json({ items: views.map(toListing) }, 201);
  });

  app.openapi(listTaskProposals, async (c) => {
    const { projectId } = c.req.valid('param');
    const page = await proposals.list(actorOf(c), projectId, c.req.valid('query'));
    return c.json({ items: page.items.map(toListing), nextCursor: page.nextCursor }, 200);
  });

  app.openapi(acceptTaskProposal, async (c) => {
    const { projectId, proposalId } = c.req.valid('param');
    const { proposal, task } = await proposals.accept(
      actorOf(c),
      projectId,
      proposalId,
      c.req.valid('json') ?? {},
    );
    return c.json({ proposal: toTaskProposal(proposal), task: toTask(task) }, 200);
  });

  app.openapi(rejectTaskProposal, async (c) => {
    const { projectId, proposalId } = c.req.valid('param');
    const proposal = await proposals.reject(
      actorOf(c),
      projectId,
      proposalId,
      c.req.valid('json') ?? {},
    );
    return c.json(toTaskProposal(proposal), 200);
  });
}
