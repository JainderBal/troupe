import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import { AGENT_IDLE_AFTER_MS, AGENT_SESSION_STATUSES } from '../../domain/agent-sessions.js';
import {
  MAX_AGENT_TOKENS,
  MAX_TOKEN_DAYS,
  MAX_TOKEN_NAME_LENGTH,
} from '../../domain/agent-tokens.js';
import { MCP_SERVER_NAME } from '../../domain/claude-code.js';
import { taskRef } from '../../domain/tasks.js';
import type { AgentActivityService, AgentSessionView } from '../../services/agent-activity.js';
import { type ClaudeCodeService, DEFAULT_CONNECTION_NAME } from '../../services/claude-code.js';
import { actorOf } from '../middleware/authentication.js';
import { PageQuerySchema, problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';
import { PersonSchema, toPerson } from './invitations.js';
import { TaskSchema, toTask } from './tasks.js';

const IDLE_MINUTES = AGENT_IDLE_AFTER_MS / 60_000;

const AgentSessionSchema = z
  .object({
    id: z.uuid(),
    person: PersonSchema.nullable().openapi({
      description: 'Whose Claude Code it is. A deleted account shows as "Deleted user".',
    }),
    task: TaskSchema,
    status: z.enum(AGENT_SESSION_STATUSES).openapi({
      description:
        `\`working\` while its calls come; \`idle\` after ${IDLE_MINUTES} minutes without one, ` +
        'until its next call about the task; `finished` once its Claude Code calls `finish_work`.',
    }),
    startedAt: z.iso.datetime(),
    lastSeenAt: z.iso.datetime().openapi({ description: 'When its latest tool call was made.' }),
    finishedAt: z.iso.datetime().nullable(),
    toolCallCount: z.number().int().min(1).openapi({ description: 'The tool calls it made.' }),
    lastTool: z.string().openapi({
      example: 'post_update',
      description: 'The Troupe tool its latest call was to.',
    }),
  })
  .openapi('AgentSession', {
    description:
      "One person's own Claude Code on one task, from `start_work` to `finish_work`, as its " +
      'calls to Troupe tell it. Only which tool and when: never what a call sent or got back.',
  });

const AgentSessionPageSchema = z
  .object({ items: z.array(AgentSessionSchema), nextCursor: z.string().nullable() })
  .openapi('AgentSessionPage');

const NewClaudeCodeConnectionSchema = z
  .strictObject({
    name: z
      .string()
      .optional()
      .openapi({
        example: 'Studio MacBook',
        description:
          `What to call its token, such as the computer it is for: 1 to ` +
          `${MAX_TOKEN_NAME_LENGTH} characters. Left out, "${DEFAULT_CONNECTION_NAME}".`,
      }),
    projectId: z
      .uuid()
      .nullable()
      .optional()
      .openapi({
        description:
          'The one project it may reach, among yours (404 `project_not_found` for another). Left ' +
          'out, it reaches every project you are in, now and later.',
      }),
    expiresInDays: z
      .number()
      .int()
      .nullable()
      .optional()
      .openapi({
        example: 90,
        description: `Days until it stops working, 1 to ${MAX_TOKEN_DAYS}. Left out, it does not expire.`,
      }),
  })
  .openapi('NewClaudeCodeConnection');

const ClaudeCodeConnectionSchema = z
  .object({
    command: z.string().openapi({
      description:
        `\`claude mcp add\`, adding Troupe's MCP server as \`${MCP_SERVER_NAME}\` for every ` +
        'folder on the computer, with a new token: paste it in a terminal once. It holds the ' +
        "token, so it is in this response only, and Troupe keeps only the token's hash.",
      example:
        'claude mcp add --transport http troupe https://api.troupe.example/mcp --scope user ' +
        '--header "Authorization: Bearer trp_…"',
    }),
    tokenId: z.uuid().openapi({
      description:
        'Its token, as `GET /api/v1/me/tokens` lists it: revoking it there disconnects this ' +
        'Claude Code.',
    }),
  })
  .openapi('ClaudeCodeConnection');

const ClaudeCodeTaskCommandSchema = z
  .object({
    taskId: z.uuid(),
    ref: z.string().openapi({ example: 'T-12' }),
    prompt: z.string().openapi({
      description: 'What to ask Claude Code, in a session already open.',
      example: 'Work on Troupe task T-12: Cut the trailer',
    }),
    command: z.string().openapi({
      description:
        'The same as a command that opens a session: paste it in a terminal in the folder with ' +
        "the task's files. The title keeps only what means itself in any shell.",
      example: 'claude "Work on Troupe task T-12: Cut the trailer"',
    }),
  })
  .openapi('ClaudeCodeTaskCommand');

const ProjectParamsSchema = z.object({
  projectId: z.uuid().openapi({ param: { name: 'projectId', in: 'path' } }),
});

const TaskParamsSchema = ProjectParamsSchema.extend({
  taskId: z.uuid().openapi({ param: { name: 'taskId', in: 'path' } }),
});

const listAgentActivity = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/agent-activity',
  tags: ['Claude Code'],
  summary: 'Whose Claude Code is working on what',
  description:
    "The project's agent sessions, last seen first, for every member to see. A session seen " +
    'again while you page moves to the top.',
  request: { params: ProjectParamsSchema, query: PageQuerySchema },
  responses: {
    200: {
      description: 'A page of sessions.',
      content: { 'application/json': { schema: AgentSessionPageSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 422, 429, 502),
  },
});

const connectClaudeCode = createRoute({
  method: 'post',
  path: '/api/v1/me/claude-code/connect',
  tags: ['Claude Code'],
  summary: 'Connect your Claude Code',
  description:
    'Makes an agent token, as `POST /api/v1/me/tokens` does, and the command that gives it to ' +
    'your Claude Code. The response is `Cache-Control: no-store`: a retry with the same ' +
    '`Idempotency-Key` gets 409 `idempotency_response_not_kept`, not the command again. You can ' +
    `have ${MAX_AGENT_TOKENS} tokens that work at a time (409 \`too_many_tokens\`). No Claude ` +
    'Code can connect another (403 `agent_not_allowed`).',
  request: {
    body: {
      required: false,
      content: { 'application/json': { schema: NewClaudeCodeConnectionSchema } },
    },
  },
  responses: {
    201: {
      description: 'The command, with its new token, this once.',
      content: { 'application/json': { schema: ClaudeCodeConnectionSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 409, 422, 429, 502),
  },
});

const getTaskCommand = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/tasks/{taskId}/claude-code-command',
  tags: ['Claude Code'],
  summary: 'The command that starts Claude Code on a task',
  description:
    'For any member, with their Claude Code connected: it finds the task by its reference ' +
    'through Troupe, so the command holds no secret.',
  request: { params: TaskParamsSchema },
  responses: {
    200: {
      description: 'The prompt and the command.',
      content: { 'application/json': { schema: ClaudeCodeTaskCommandSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 429, 502),
  },
});

function toAgentSession({
  session,
  status,
  person,
  task,
}: AgentSessionView): z.infer<typeof AgentSessionSchema> {
  return {
    id: session.id,
    person: toPerson(person),
    task: toTask(task),
    status,
    startedAt: session.startedAt.toISOString(),
    lastSeenAt: session.lastSeenAt.toISOString(),
    finishedAt: session.finishedAt?.toISOString() ?? null,
    toolCallCount: session.toolCallCount,
    lastTool: session.lastTool,
  };
}

export function registerClaudeCodeRoutes(
  app: OpenAPIHono<AppEnv>,
  services: {
    readonly agentActivity: AgentActivityService;
    readonly claudeCode: ClaudeCodeService;
  },
): void {
  const { agentActivity, claudeCode } = services;

  app.openapi(listAgentActivity, async (c) => {
    const { projectId } = c.req.valid('param');
    const page = await agentActivity.list(actorOf(c), projectId, c.req.valid('query'));
    return c.json({ items: page.items.map(toAgentSession), nextCursor: page.nextCursor }, 200);
  });

  app.openapi(connectClaudeCode, async (c) => {
    const connection = await claudeCode.connect(actorOf(c), c.req.valid('json') ?? {});
    // Kept by no cache, and by no idempotency store either: the command holds the token.
    c.header('Cache-Control', 'no-store');
    return c.json({ command: connection.command, tokenId: connection.tokenId }, 201);
  });

  app.openapi(getTaskCommand, async (c) => {
    const { projectId, taskId } = c.req.valid('param');
    const { task, prompt, command } = await claudeCode.taskCommand(actorOf(c), projectId, taskId);
    return c.json({ taskId: task.id, ref: taskRef(task), prompt, command }, 200);
  });
}
