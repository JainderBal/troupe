import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import {
  DELIVERABLE_FIELDS,
  type Deliverable,
  PROPOSAL_STATUSES,
  awaitingAcceptance,
  type TermsProposal,
} from '../../domain/terms.js';
import type { TermsService, VersionDiff } from '../../services/terms.js';
import { actorOf } from '../middleware/authentication.js';
import { PageQuerySchema, problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';

export const IsoDate = z.iso.date().openapi({ example: '2026-04-30' });

export const DeliverableSchema = z
  .object({
    key: z.string().openapi({
      description: 'Stays the same across versions; send it back to keep a deliverable.',
    }),
    userId: z.uuid().openapi({ description: 'The member who delivers it.' }),
    description: z.string().openapi({ example: 'Edit the launch film' }),
    quantity: z.int().openapi({ example: 1 }),
    dueDate: IsoDate.nullable(),
  })
  .openapi('Deliverable');

export const SplitLineSchema = z
  .object({
    userId: z.uuid(),
    bps: z.int().openapi({ description: 'Basis points: 10,000 is 100%.', example: 5_000 }),
  })
  .openapi('SplitLine');

const ProposalSchema = z
  .object({
    id: z.uuid(),
    version: z.int().openapi({ example: 2 }),
    parentVersion: z.int().nullable().openapi({
      description: 'The version this one answers or builds on.',
    }),
    proposedBy: z.uuid(),
    status: z.enum(PROPOSAL_STATUSES).openapi({
      description:
        '`open` until every member accepts (`accepted`), a member declines (`declined`), the ' +
        'proposer withdraws it (`withdrawn`), a counter-offer replaces it (`superseded`), or the ' +
        'members change (`cancelled`).',
    }),
    startDate: IsoDate.nullable(),
    endDate: IsoDate.nullable(),
    notes: z.string().nullable(),
    deliverables: z.array(DeliverableSchema),
    split: z.array(SplitLineSchema).openapi({ description: 'A line for every member.' }),
    acceptances: z.array(z.object({ userId: z.uuid(), acceptedAt: z.iso.datetime() })),
    awaiting: z.array(z.uuid()).openapi({
      description: 'Members who have yet to accept an open proposal.',
    }),
    createdAt: z.iso.datetime(),
    closedAt: z.iso.datetime().nullable(),
  })
  .openapi('TermsProposal');

const ProposalPageSchema = z
  .object({ items: z.array(ProposalSchema), nextCursor: z.string().nullable() })
  .openapi('TermsProposalPage');

const NewProposalSchema = z
  .strictObject({
    basedOnVersion: z
      .int()
      .min(1)
      .optional()
      .openapi({
        description:
          'The version this answers. Required while a proposal is open (a counter-offer names ' +
          'the open version); otherwise optional, to build on an earlier version.',
      }),
    startDate: IsoDate.nullable().optional(),
    endDate: IsoDate.nullable().optional(),
    notes: z.string().nullable().optional(),
    deliverables: z
      .array(
        z.strictObject({
          key: z.string().max(64).optional().openapi({
            description: 'A deliverable of the version built on; leave out for a new one.',
          }),
          userId: z.uuid(),
          description: z.string(),
          quantity: z.int().optional().openapi({ description: 'Default 1.' }),
          dueDate: IsoDate.nullable().optional(),
        }),
      )
      .max(200),
    split: z
      .array(z.strictObject({ userId: z.uuid(), bps: z.int() }))
      .max(200)
      .openapi({ description: 'A share for every member, adding up to 10,000.' }),
  })
  .openapi('NewTermsProposal');

const ChangeOf = <T extends z.ZodType>(schema: T) =>
  z.object({ from: schema, to: schema }).nullable();

const DiffSchema = z
  .object({
    fromVersion: z.int(),
    toVersion: z.int(),
    startDate: ChangeOf(IsoDate.nullable()),
    endDate: ChangeOf(IsoDate.nullable()),
    notes: ChangeOf(z.string().nullable()),
    deliverables: z.array(
      z.object({
        key: z.string(),
        change: z.enum(['added', 'removed', 'changed']),
        from: DeliverableSchema.nullable(),
        to: DeliverableSchema.nullable(),
        fields: z.array(z.enum(DELIVERABLE_FIELDS)),
      }),
    ),
    split: z.array(z.object({ userId: z.uuid(), from: z.int(), to: z.int() })).openapi({
      description: 'Members whose share changed; a member missing from one side has 0 there.',
    }),
  })
  .openapi('TermsDiff');

const ProjectParamsSchema = z.object({
  projectId: z.uuid().openapi({ param: { name: 'projectId', in: 'path' } }),
});
const VersionParamsSchema = ProjectParamsSchema.extend({
  version: z.coerce
    .number()
    .int()
    .min(1)
    .openapi({ param: { name: 'version', in: 'path' }, example: 2 }),
});

const BASE = '/api/v1/projects/{projectId}/terms/proposals';

const proposalResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: ProposalSchema } },
});

const listProposals = createRoute({
  method: 'get',
  path: BASE,
  tags: ['Terms'],
  summary: "List a project's terms proposals",
  request: { params: ProjectParamsSchema, query: PageQuerySchema },
  responses: {
    200: {
      description: 'Newest version first.',
      content: { 'application/json': { schema: ProposalPageSchema } },
    },
    ...problemResponses(400, 401, 404, 422, 429, 502),
  },
});

const createProposal = createRoute({
  method: 'post',
  path: BASE,
  tags: ['Terms'],
  summary: 'Propose terms, or counter the open proposal',
  description:
    'Creates the next version, which the proposer accepts at once. One proposal is open at a ' +
    'time: to counter it, name it in `basedOnVersion`; it is then superseded. Web app only.',
  request: {
    params: ProjectParamsSchema,
    body: { required: true, content: { 'application/json': { schema: NewProposalSchema } } },
  },
  responses: {
    201: proposalResponse('The new version: `open`, or `accepted` in a project of one.'),
    ...problemResponses(400, 401, 403, 404, 409, 422, 429, 502),
  },
});

const getProposal = createRoute({
  method: 'get',
  path: `${BASE}/{version}`,
  tags: ['Terms'],
  summary: 'One version of the terms',
  request: { params: VersionParamsSchema },
  responses: {
    200: proposalResponse('The proposal.'),
    ...problemResponses(400, 401, 404, 429, 502),
  },
});

function answer(action: 'accept' | 'decline' | 'withdraw', summary: string, description: string) {
  return createRoute({
    method: 'post',
    path: `${BASE}/{version}/${action}`,
    tags: ['Terms'],
    summary,
    description: `${description} Naming any version but the open one is a 409. Web app only.`,
    request: { params: VersionParamsSchema },
    responses: {
      200: proposalResponse('The proposal.'),
      ...problemResponses(400, 401, 403, 404, 409, 429, 502),
    },
  });
}

const acceptProposal = answer(
  'accept',
  'Accept the open proposal',
  'Once every member has accepted, the proposal is `accepted` and becomes the agreement.',
);
const declineProposal = answer(
  'decline',
  'Decline the open proposal',
  'Anyone may then propose again. The proposer withdraws instead.',
);
const withdrawProposal = answer(
  'withdraw',
  'Withdraw the open proposal',
  'For the member who proposed it, or an owner.',
);

const diffProposal = createRoute({
  method: 'get',
  path: `${BASE}/{version}/diff`,
  tags: ['Terms'],
  summary: 'What changed between two versions',
  request: {
    params: VersionParamsSchema,
    query: z.object({
      against: z.coerce.number().int().min(1).optional().openapi({
        description: 'The version to compare with; by default the one this version answers.',
      }),
    }),
  },
  responses: {
    200: {
      description: 'Changed dates and notes, deliverables and split lines.',
      content: { 'application/json': { schema: DiffSchema } },
    },
    ...problemResponses(400, 401, 404, 422, 429, 502),
  },
});

export function toDeliverable(item: Deliverable): z.infer<typeof DeliverableSchema> {
  return { ...item };
}

function toProposal(proposal: TermsProposal): z.infer<typeof ProposalSchema> {
  return {
    id: proposal.id,
    version: proposal.version,
    parentVersion: proposal.parentVersion,
    proposedBy: proposal.proposedBy,
    status: proposal.status,
    startDate: proposal.startDate,
    endDate: proposal.endDate,
    notes: proposal.notes,
    deliverables: proposal.deliverables.map(toDeliverable),
    split: proposal.split.map(({ userId, bps }) => ({ userId, bps })),
    acceptances: proposal.acceptances.map(({ userId, acceptedAt }) => ({
      userId,
      acceptedAt: acceptedAt.toISOString(),
    })),
    awaiting: proposal.status === 'open' ? awaitingAcceptance(proposal) : [],
    createdAt: proposal.createdAt.toISOString(),
    closedAt: proposal.closedAt?.toISOString() ?? null,
  };
}

function toDiff(diff: VersionDiff): z.infer<typeof DiffSchema> {
  return {
    ...diff,
    deliverables: diff.deliverables.map((item) => ({
      ...item,
      from: item.from === null ? null : toDeliverable(item.from),
      to: item.to === null ? null : toDeliverable(item.to),
      fields: [...item.fields],
    })),
    split: [...diff.split],
  };
}

export function registerTermsRoutes(app: OpenAPIHono<AppEnv>, terms: TermsService): void {
  app.openapi(listProposals, async (c) => {
    const { projectId } = c.req.valid('param');
    const page = await terms.list(actorOf(c), projectId, c.req.valid('query'));
    return c.json({ items: page.items.map(toProposal), nextCursor: page.nextCursor }, 200);
  });

  app.openapi(createProposal, async (c) => {
    const { projectId } = c.req.valid('param');
    const proposal = await terms.propose(actorOf(c), projectId, c.req.valid('json'));
    return c.json(toProposal(proposal), 201);
  });

  app.openapi(getProposal, async (c) => {
    const { projectId, version } = c.req.valid('param');
    return c.json(toProposal(await terms.get(actorOf(c), projectId, version)), 200);
  });

  app.openapi(acceptProposal, async (c) => {
    const { projectId, version } = c.req.valid('param');
    return c.json(toProposal(await terms.accept(actorOf(c), projectId, version)), 200);
  });

  app.openapi(declineProposal, async (c) => {
    const { projectId, version } = c.req.valid('param');
    return c.json(toProposal(await terms.decline(actorOf(c), projectId, version)), 200);
  });

  app.openapi(withdrawProposal, async (c) => {
    const { projectId, version } = c.req.valid('param');
    return c.json(toProposal(await terms.withdraw(actorOf(c), projectId, version)), 200);
  });

  app.openapi(diffProposal, async (c) => {
    const { projectId, version } = c.req.valid('param');
    const { against } = c.req.valid('query');
    return c.json(toDiff(await terms.diff(actorOf(c), projectId, version, against)), 200);
  });
}
