import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import {
  type Brief,
  type BriefFacts,
  type BriefList,
  BRIEF_KINDS,
  BRIEF_LIST_LIMIT,
  BRIEF_WRITERS,
  DUE_SOON_DAYS,
} from '../../domain/briefs.js';
import { BRIEF_REQUESTS_PER_DAY, type BriefService } from '../../services/briefs.js';
import { actorOf } from '../middleware/authentication.js';
import { PageQuerySchema, problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';

const BriefPersonSchema = z
  .object({
    userId: z.uuid(),
    name: z.string().openapi({ description: 'Their name when the brief was written.' }),
  })
  .openapi('BriefPerson');

const BriefTaskSchema = z
  .object({
    taskId: z.uuid(),
    ref: z.string().openapi({ example: 'T-4' }),
    title: z.string(),
    assignee: BriefPersonSchema.nullable(),
    dueDate: z.iso.date().nullable(),
  })
  .openapi('BriefTask');

const BlockedBriefTaskSchema = BriefTaskSchema.extend({
  reason: z.string().openapi({ description: 'Why it is blocked, as its people put it.' }),
}).openapi('BlockedBriefTask');

const BriefProposalSchema = z
  .object({
    proposalId: z.uuid(),
    title: z.string(),
    proposedBy: BriefPersonSchema.nullable(),
  })
  .openapi('BriefProposal');

const SHOWN = `The first ${String(BRIEF_LIST_LIMIT)}; \`total\` counts them all.`;
const TOTAL = z.int().nonnegative();

const BriefTaskListSchema = z
  .object({ items: z.array(BriefTaskSchema).openapi({ description: SHOWN }), total: TOTAL })
  .openapi('BriefTaskList');

const BriefFactsSchema = z
  .object({
    day: z.iso.date().openapi({ description: "The project's date the brief is for." }),
    since: z.iso.datetime().openapi({ description: 'Work done after this counts as done.' }),
    done: BriefTaskListSchema,
    inProgress: BriefTaskListSchema,
    blocked: z
      .object({
        items: z.array(BlockedBriefTaskSchema).openapi({ description: SHOWN }),
        total: TOTAL,
      })
      .openapi('BlockedBriefTaskList'),
    inReview: BriefTaskListSchema,
    overdue: BriefTaskListSchema,
    dueSoon: BriefTaskListSchema.openapi({
      description: `Open tasks due in the next ${String(DUE_SOON_DAYS)} days, today included.`,
    }),
    proposals: z
      .object({ items: z.array(BriefProposalSchema).openapi({ description: SHOWN }), total: TOTAL })
      .openapi('BriefProposalList'),
    terms: z
      .object({ version: z.int().positive(), waitingOn: z.array(BriefPersonSchema) })
      .nullable()
      .openapi({ description: 'The open terms, and who has yet to accept them.' }),
  })
  .openapi('BriefFacts');

const BriefSchema = z
  .object({
    id: z.uuid(),
    projectId: z.uuid(),
    kind: z.enum(BRIEF_KINDS).openapi({
      description: '`daily`, each morning, or `on_demand`, asked for by an owner.',
    }),
    day: z.iso.date(),
    since: z.iso.datetime(),
    summary: z.string().openapi({
      description: 'Plain text, on one line. Render it as untrusted text.',
      example: '2 tasks were finished since the last brief.',
    }),
    writer: z.enum(BRIEF_WRITERS).openapi({
      description: '`template`, or `claude` when Troupe has an Anthropic API key.',
    }),
    model: z.string().nullable().openapi({ description: 'The model that wrote the summary.' }),
    messageId: z
      .uuid()
      .nullable()
      .openapi({
        description:
          "The message in the project's channel it was posted as; null for a quiet day's brief, " +
          'which is kept but not posted.',
      }),
    requestedBy: z.uuid().nullable().openapi({ description: 'Null for a daily brief.' }),
    facts: BriefFactsSchema,
    createdAt: z.iso.datetime(),
  })
  .openapi('Brief');

const BriefPageSchema = z
  .object({ items: z.array(BriefSchema), nextCursor: z.string().nullable() })
  .openapi('BriefPage');

const BriefRequestedSchema = z
  .object({ briefId: z.uuid().openapi({ description: 'The brief, once it is written.' }) })
  .openapi('BriefRequested');

const ProjectParamsSchema = z.object({
  projectId: z.uuid().openapi({ param: { name: 'projectId', in: 'path' } }),
});

const listBriefs = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/briefs',
  tags: ['Briefs'],
  summary: "A project's briefs",
  description:
    "What Troupe's project agent posted in the project's channel, newest first, with the facts " +
    "each was written from; quiet days' briefs too, which were not posted. Every member reads " +
    'them.',
  request: { params: ProjectParamsSchema, query: PageQuerySchema },
  responses: {
    200: {
      description: 'A page of briefs.',
      content: { 'application/json': { schema: BriefPageSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 422, 429, 502),
  },
});

const requestBrief = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/briefs',
  tags: ['Briefs'],
  summary: 'Ask for a brief now',
  description:
    "Owners only. Troupe writes the brief in the background and posts it in the project's " +
    `channel, usually within a minute. A project may ask ${String(BRIEF_REQUESTS_PER_DAY)} times ` +
    'a day (UTC), besides its daily brief; then 429 `brief_quota`, with `Retry-After`.',
  request: { params: ProjectParamsSchema },
  responses: {
    202: {
      description: 'The brief will be written.',
      content: { 'application/json': { schema: BriefRequestedSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 409, 429, 502),
  },
});

function toFacts(facts: BriefFacts): z.infer<typeof BriefFactsSchema> {
  const list = <T>({ items, total }: BriefList<T>) => ({ items: [...items], total });
  return {
    day: facts.day,
    since: facts.since,
    done: list(facts.done),
    inProgress: list(facts.inProgress),
    blocked: list(facts.blocked),
    inReview: list(facts.inReview),
    overdue: list(facts.overdue),
    dueSoon: list(facts.dueSoon),
    proposals: list(facts.proposals),
    terms:
      facts.terms === null
        ? null
        : { version: facts.terms.version, waitingOn: [...facts.terms.waitingOn] },
  };
}

function toBrief(brief: Brief): z.infer<typeof BriefSchema> {
  return {
    id: brief.id,
    projectId: brief.projectId,
    kind: brief.kind,
    day: brief.day,
    since: brief.since.toISOString(),
    summary: brief.summary,
    writer: brief.writer,
    model: brief.model,
    messageId: brief.messageId,
    requestedBy: brief.requestedBy,
    facts: toFacts(brief.facts),
    createdAt: brief.createdAt.toISOString(),
  };
}

export function registerBriefRoutes(app: OpenAPIHono<AppEnv>, briefs: BriefService): void {
  app.openapi(listBriefs, async (c) => {
    const { projectId } = c.req.valid('param');
    const page = await briefs.list(actorOf(c), projectId, c.req.valid('query'));
    return c.json({ items: page.items.map(toBrief), nextCursor: page.nextCursor }, 200);
  });

  app.openapi(requestBrief, async (c) => {
    const { projectId } = c.req.valid('param');
    return c.json(await briefs.request(actorOf(c), projectId), 202);
  });
}
