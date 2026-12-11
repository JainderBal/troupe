import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import { SUPPORTED_CURRENCIES } from '../../domain/money.js';
import {
  DELIVERABLE_FIELDS,
  type Deliverable,
  LEAVER_RULES,
  MAX_SOURCES,
  PROPOSAL_STATUSES,
  SOURCE_FIELDS,
  SOURCE_KINDS,
  awaitingAcceptance,
  type Terms,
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

const PAY_DESCRIPTION =
  'What the member is paid, at the end, from what the project brings in: a `share` in basis ' +
  "points (100 is 1%), a `fixed` amount in cents of the terms' currency, or `credit` only.";

export const SplitLineSchema = z
  .discriminatedUnion('kind', [
    z.object({
      userId: z.uuid(),
      kind: z.literal('share'),
      bps: z.int().openapi({ description: 'Basis points: 10,000 is 100%.', example: 5_000 }),
    }),
    z.object({
      userId: z.uuid(),
      kind: z.literal('fixed'),
      cents: z.int().openapi({ example: 50_000 }),
    }),
    z.object({ userId: z.uuid(), kind: z.literal('credit') }),
  ])
  .openapi('SplitLine', { description: PAY_DESCRIPTION });

export const MemberPaySchema = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('share'), bps: z.int() }),
    z.object({ kind: z.literal('fixed'), cents: z.int() }),
    z.object({ kind: z.literal('credit') }),
  ])
  .openapi('MemberPay', { description: PAY_DESCRIPTION });

const SOURCE_KIND_DESCRIPTION =
  '`through_troupe`: paid into Troupe and split there, such as backing, sales or tickets. ' +
  "`kept`: each member's own earnings on their own channel, with nothing to split. " +
  '`settled_up`: lands with one member, the receiver, who pays it in to be split.';

export const SourceSchema = z
  .object({
    key: z.string().openapi({
      description: 'Stays the same across versions; send it back to keep a source.',
    }),
    label: z.string().openapi({ example: 'Pre-orders' }),
    kind: z.enum(SOURCE_KINDS).openapi({ description: SOURCE_KIND_DESCRIPTION }),
    receiverId: z.uuid().nullable().openapi({
      description: 'The member a `settled_up` source lands with; null for the other kinds.',
    }),
  })
  .openapi('RevenueSource', { description: 'One way the project makes money.' });

const LEAVER_RULE_DESCRIPTION =
  'What a member who leaves keeps: the share their approved parts earned (`keep_approved`), or ' +
  'nothing (`forfeit`).';

/** The parts of the terms (#16, #95): the same in a proposal, an agreement and a draft. */
export const termsFields = {
  startDate: IsoDate.nullable(),
  endDate: IsoDate.nullable(),
  releaseDate: IsoDate.nullable().openapi({ description: 'The day everyone posts their part.' }),
  notes: z.string().nullable(),
  deliverables: z.array(DeliverableSchema),
  split: z.array(SplitLineSchema).openapi({
    description: 'A line for every member. Shares add up to 10,000 basis points.',
  }),
  currency: z.enum(SUPPORTED_CURRENCIES).openapi({
    description: 'Every amount in the terms is in it.',
    example: 'usd',
  }),
  sources: z.array(SourceSchema).openapi({ description: 'Every way the project makes money.' }),
  costsRepaidFirst: z.boolean().openapi({
    description:
      'Whether approved costs are repaid before fixed amounts and shares. Off unless the team ' +
      'turns it on: what a member chips in for a cost never changes their cut.',
  }),
  conceptOwnerId: z.uuid().openapi({
    description: 'Whose idea the project is, should it end without shipping.',
  }),
  leaverRule: z.enum(LEAVER_RULES).openapi({ description: LEAVER_RULE_DESCRIPTION }),
};

const TermsDraftSchema = z.object(termsFields).openapi('TermsDraft');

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
    ...termsFields,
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
    releaseDate: IsoDate.nullable().optional().openapi({
      description: 'The day everyone posts their part; not before the start date.',
    }),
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
      .array(
        z.union([
          z.strictObject({
            userId: z.uuid(),
            kind: z.literal('share').optional().openapi({ description: 'The default.' }),
            bps: z.int().openapi({ description: '0 to 10,000.' }),
          }),
          z.strictObject({
            userId: z.uuid(),
            kind: z.literal('fixed'),
            cents: z.int().openapi({ description: 'At least 100: one unit of the currency.' }),
          }),
          z.strictObject({ userId: z.uuid(), kind: z.literal('credit') }),
        ]),
      )
      .max(200)
      .openapi({
        description:
          'A line for every member: a share, a fixed amount or a credit. Shares add up to ' +
          '10,000 basis points, and at least one member is paid a share.',
      }),
    currency: z
      .string()
      .optional()
      .openapi({
        description: `One of ${SUPPORTED_CURRENCIES.join(', ')}. Default usd.`,
        example: 'usd',
      }),
    sources: z
      .array(
        z.strictObject({
          key: z.string().max(64).optional().openapi({
            description: 'A source of the version built on; leave out for a new one.',
          }),
          label: z.string(),
          kind: z.enum(SOURCE_KINDS).openapi({ description: SOURCE_KIND_DESCRIPTION }),
          receiverId: z.uuid().nullable().optional().openapi({
            description: 'For a `settled_up` source, and only for one: the member it lands with.',
          }),
        }),
      )
      .max(100)
      .optional()
      .openapi({
        description:
          `At most ${MAX_SOURCES}. Default: one \`kept\` source, each member's own channels. ` +
          'Send the sources of the version you answer, with their keys, to keep them.',
      }),
    costsRepaidFirst: z.boolean().optional().openapi({ description: 'Default false.' }),
    conceptOwnerId: z.uuid().optional().openapi({
      description: "A member. Default: the project's creator, if still in it, else you.",
    }),
    leaverRule: z
      .enum(LEAVER_RULES)
      .optional()
      .openapi({ description: `${LEAVER_RULE_DESCRIPTION} Default \`keep_approved\`.` }),
  })
  .openapi('NewTermsProposal', {
    description: 'The whole terms: a field left out takes its default, not the answered value.',
  });

const ChangeOf = <T extends z.ZodType>(schema: T) =>
  z.object({ from: schema, to: schema }).nullable();

const DiffSchema = z
  .object({
    fromVersion: z.int(),
    toVersion: z.int(),
    startDate: ChangeOf(IsoDate.nullable()),
    endDate: ChangeOf(IsoDate.nullable()),
    releaseDate: ChangeOf(IsoDate.nullable()),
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
    split: z
      .array(
        z.object({
          userId: z.uuid(),
          from: MemberPaySchema.nullable(),
          to: MemberPaySchema.nullable(),
        }),
      )
      .openapi({
        description: 'Members whose pay changed; null on the side a member is missing from.',
      }),
    currency: ChangeOf(z.enum(SUPPORTED_CURRENCIES)),
    sources: z.array(
      z.object({
        key: z.string(),
        change: z.enum(['added', 'removed', 'changed']),
        from: SourceSchema.nullable(),
        to: SourceSchema.nullable(),
        fields: z.array(z.enum(SOURCE_FIELDS)),
      }),
    ),
    costsRepaidFirst: ChangeOf(z.boolean()),
    conceptOwnerId: ChangeOf(z.uuid()),
    leaverRule: ChangeOf(z.enum(LEAVER_RULES)),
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

const draftTerms = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/terms/draft',
  tags: ['Terms'],
  summary: 'The terms a new proposal starts from',
  description:
    'Each member paid what their role offers, and the defaults for the rest. Change it as the ' +
    'team likes and send it as a new proposal; its shares need not add up yet. A counter-offer ' +
    'or an amendment starts from the version it builds on instead.',
  request: { params: ProjectParamsSchema },
  responses: {
    200: {
      description: 'The starting terms.',
      content: { 'application/json': { schema: TermsDraftSchema } },
    },
    ...problemResponses(400, 401, 404, 429, 502),
  },
});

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
    'time: to counter it, name it in `basedOnVersion`; it is then superseded. Web app only. ' +
    'What people already paid for holds the terms: once a campaign launches, they keep its ' +
    'currency, sources and release date, and while an offer is on sale, its currency and its ' +
    'source paid through Troupe (#144). Terms that change one fail with 422 `terms_invalid`, ' +
    'its field errors `currency_locked`, `source_locked` or `release_date_locked`.',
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

/** The parts of the terms, as `termsFields` describes them. */
export function toTerms(terms: Terms): z.infer<typeof TermsDraftSchema> {
  return {
    startDate: terms.startDate,
    endDate: terms.endDate,
    releaseDate: terms.releaseDate,
    notes: terms.notes,
    deliverables: terms.deliverables.map(toDeliverable),
    split: terms.split.map((line) => ({ ...line })),
    currency: terms.currency,
    sources: terms.sources.map((source) => ({ ...source })),
    costsRepaidFirst: terms.costsRepaidFirst,
    conceptOwnerId: terms.conceptOwnerId,
    leaverRule: terms.leaverRule,
  };
}

function toProposal(proposal: TermsProposal): z.infer<typeof ProposalSchema> {
  return {
    id: proposal.id,
    version: proposal.version,
    parentVersion: proposal.parentVersion,
    proposedBy: proposal.proposedBy,
    status: proposal.status,
    ...toTerms(proposal),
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
    split: diff.split.map((line) => ({ ...line })),
    sources: diff.sources.map((item) => ({ ...item, fields: [...item.fields] })),
  };
}

export function registerTermsRoutes(app: OpenAPIHono<AppEnv>, terms: TermsService): void {
  app.openapi(draftTerms, async (c) => {
    const { projectId } = c.req.valid('param');
    return c.json(toTerms(await terms.draft(actorOf(c), projectId)), 200);
  });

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
