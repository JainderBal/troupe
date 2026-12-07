import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import type { Agreement } from '../../domain/agreements.js';
import type { AgreementService } from '../../services/agreements.js';
import { actorOf } from '../middleware/authentication.js';
import { PageQuerySchema, problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';
import { DeliverableSchema, IsoDate, SplitLineSchema, toDeliverable } from './terms.js';

const AgreementSchema = z
  .object({
    id: z.uuid(),
    version: z.int().openapi({
      description: '1 for the first agreement, then one more for each accepted amendment.',
      example: 2,
    }),
    proposalVersion: z.int().openapi({ description: 'The terms version it was made from.' }),
    effectiveFrom: z.iso.datetime().openapi({
      description: 'When it took effect: when its last member accepted the terms.',
    }),
    startDate: IsoDate.nullable(),
    endDate: IsoDate.nullable(),
    notes: z.string().nullable(),
    deliverables: z.array(DeliverableSchema),
    split: z.array(SplitLineSchema).openapi({
      description:
        'Shares in basis points. Members who joined since have none until an amendment names ' +
        'them; members who left keep theirs until one drops them.',
    }),
    acceptedBy: z.array(z.object({ userId: z.uuid(), acceptedAt: z.iso.datetime() })),
  })
  .openapi('Agreement');

const AgreementPageSchema = z
  .object({ items: z.array(AgreementSchema), nextCursor: z.string().nullable() })
  .openapi('AgreementPage');

const ProjectParamsSchema = z.object({
  projectId: z.uuid().openapi({ param: { name: 'projectId', in: 'path' } }),
});
const VersionParamsSchema = ProjectParamsSchema.extend({
  version: z.coerce
    .number()
    .int()
    .min(1)
    .openapi({ param: { name: 'version', in: 'path' }, example: 1 }),
});

const BASE = '/api/v1/projects/{projectId}/agreements';

const agreementResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: AgreementSchema } },
});

const listAgreements = createRoute({
  method: 'get',
  path: BASE,
  tags: ['Agreements'],
  summary: "List a project's agreements",
  description: 'Every version, newest first. Agreements never change once made.',
  request: { params: ProjectParamsSchema, query: PageQuerySchema },
  responses: {
    200: {
      description: 'A page of agreements.',
      content: { 'application/json': { schema: AgreementPageSchema } },
    },
    ...problemResponses(400, 401, 404, 422, 429, 502),
  },
});

const currentAgreement = createRoute({
  method: 'get',
  path: `${BASE}/current`,
  tags: ['Agreements'],
  summary: 'The latest agreement',
  description: 'A 404 `agreement_not_found` until the members first agree on terms.',
  request: { params: ProjectParamsSchema },
  responses: {
    200: agreementResponse('The latest version.'),
    ...problemResponses(400, 401, 404, 429, 502),
  },
});

const agreementAt = createRoute({
  method: 'get',
  path: `${BASE}/at`,
  tags: ['Agreements'],
  summary: 'The agreement in force at a time',
  description:
    'The latest version that had taken effect by `time`, as sales are split. A 404 ' +
    '`agreement_not_found` before the first took effect.',
  request: {
    params: ProjectParamsSchema,
    query: z.object({
      time: z.iso.datetime({ offset: true }).openapi({ example: '2026-04-02T15:30:00Z' }),
    }),
  },
  responses: {
    200: agreementResponse('The version in force then.'),
    ...problemResponses(400, 401, 404, 429, 502),
  },
});

const getAgreement = createRoute({
  method: 'get',
  path: `${BASE}/{version}`,
  tags: ['Agreements'],
  summary: 'One version of the agreement',
  request: { params: VersionParamsSchema },
  responses: {
    200: agreementResponse('The agreement.'),
    ...problemResponses(400, 401, 404, 429, 502),
  },
});

function toAgreement(agreement: Agreement): z.infer<typeof AgreementSchema> {
  return {
    id: agreement.id,
    version: agreement.version,
    proposalVersion: agreement.proposalVersion,
    effectiveFrom: agreement.effectiveFrom.toISOString(),
    startDate: agreement.startDate,
    endDate: agreement.endDate,
    notes: agreement.notes,
    deliverables: agreement.deliverables.map(toDeliverable),
    split: agreement.split.map(({ userId, bps }) => ({ userId, bps })),
    acceptedBy: agreement.acceptedBy.map(({ userId, acceptedAt }) => ({
      userId,
      acceptedAt: acceptedAt.toISOString(),
    })),
  };
}

export function registerAgreementRoutes(
  app: OpenAPIHono<AppEnv>,
  agreements: AgreementService,
): void {
  app.openapi(listAgreements, async (c) => {
    const { projectId } = c.req.valid('param');
    const page = await agreements.list(actorOf(c), projectId, c.req.valid('query'));
    return c.json({ items: page.items.map(toAgreement), nextCursor: page.nextCursor }, 200);
  });

  // `current` and `at` before `{version}`, which would otherwise take them for a version.
  app.openapi(currentAgreement, async (c) => {
    const { projectId } = c.req.valid('param');
    return c.json(toAgreement(await agreements.current(actorOf(c), projectId)), 200);
  });

  app.openapi(agreementAt, async (c) => {
    const { projectId } = c.req.valid('param');
    const time = new Date(c.req.valid('query').time);
    return c.json(toAgreement(await agreements.at(actorOf(c), projectId, time)), 200);
  });

  app.openapi(getAgreement, async (c) => {
    const { projectId, version } = c.req.valid('param');
    return c.json(toAgreement(await agreements.get(actorOf(c), projectId, version)), 200);
  });
}
