import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import {
  CANCEL_REQUEST_STATUSES,
  LAPSE_REASONS,
  MAX_CANCEL_REASON_LENGTH,
} from '../../domain/cancel-requests.js';
import type { CancelRequestService, CancelRequestView } from '../../services/cancel-requests.js';
import { actorOf } from '../middleware/authentication.js';
import { problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';

const BY_HAND =
  'By hand in the web app only: Claude Code gets 403 `agent_not_allowed` here, as for every ' +
  'route of the request.';

const ApprovalSchema = z
  .object({
    userId: z.uuid(),
    at: z.iso.datetime(),
  })
  .openapi('CancelApproval');

const CancelRequestSchema = z
  .object({
    id: z.uuid(),
    projectId: z.uuid(),
    requestedBy: z.uuid().openapi({ description: 'The owner who asked.' }),
    reason: z.string().openapi({ description: 'Why, as they wrote it.' }),
    status: z.enum(CANCEL_REQUEST_STATUSES).openapi({
      description:
        '`open` while everyone who works in the project decides; `approved` once all of them ' +
        'did, which cancelled the project; `declined` by one of them; `withdrawn` by whoever ' +
        'asked; `lapsed` when the team changed or the project ended another way.',
    }),
    approvals: z.array(ApprovalSchema).openapi({
      description: 'Who approved, in order: whoever asked first.',
    }),
    awaiting: z.array(z.uuid()).openapi({
      description: 'Who works in the project and has not approved yet; empty once it ended.',
    }),
    decidedBy: z
      .uuid()
      .nullable()
      .openapi({
        description:
          'Who ended it: the last to approve, whoever declined, or whoever withdrew it. Null while ' +
          'open, and when it lapsed.',
      }),
    decidedAt: z.iso.datetime().nullable(),
    lapseReason: z
      .enum(LAPSE_REASONS)
      .nullable()
      .openapi({
        description:
          'Why it lapsed: someone joined or left the work, or the project was completed, or ' +
          'cancelled by the 90-day rule.',
      }),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    version: z.number().int(),
  })
  .openapi('CancelRequest', {
    description:
      'A request to cancel a funded project (#99) and refund its backers what they paid, less ' +
      'the fee Stripe kept on each payment.',
  });

const CancelRequestInputSchema = z
  .strictObject({
    reason: z.string().openapi({
      description: `Why the project should be cancelled: 1 to ${MAX_CANCEL_REASON_LENGTH} characters.`,
      example: "We can't finish the film: our lead has left and the location fell through.",
    }),
  })
  .openapi('CancelRequestInput');

const CancelDecisionSchema = z
  .strictObject({
    requestId: z.uuid().openapi({
      description:
        'The request you decide on, as you read it: if it ended meanwhile, 409 ' +
        '`cancel_request_closed`.',
    }),
  })
  .openapi('CancelDecision');

const ProjectParamsSchema = z.object({
  projectId: z.uuid().openapi({ param: { name: 'projectId', in: 'path' } }),
});

const PATH = '/api/v1/projects/{projectId}/cancel-request';

const requestResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: CancelRequestSchema } },
});

const decisionBody = {
  required: true,
  content: { 'application/json': { schema: CancelDecisionSchema } },
};

const getRequest = createRoute({
  method: 'get',
  path: PATH,
  tags: ['Backing'],
  summary: 'The request to cancel the project',
  description:
    'The open one, or else the newest, for everyone who works in the project. 404 ' +
    `\`cancel_request_not_found\` before anyone asked. ${BY_HAND}`,
  request: { params: ProjectParamsSchema },
  responses: {
    200: requestResponse('The request.'),
    ...problemResponses(400, 401, 403, 404, 429, 502),
  },
});

const createRequest = createRoute({
  method: 'post',
  path: PATH,
  tags: ['Backing'],
  summary: 'Ask to cancel the project',
  description:
    'Owners only. Only once its campaign collected its pledges (409 `campaign_not_collected`), ' +
    'before anyone was paid out (409 `paid_out`), and one request at a time (409 ' +
    '`cancel_request_open`). The owner who asks approves it; the project is cancelled once ' +
    'everyone who works in it approves, and one decline ends the request. Then every backer who ' +
    'paid is refunded, less the fee Stripe kept, the project is read-only and its page closes. ' +
    `A reason too long or empty is 422 \`cancel_request_invalid\`. ${BY_HAND}`,
  request: {
    params: ProjectParamsSchema,
    body: {
      required: true,
      content: { 'application/json': { schema: CancelRequestInputSchema } },
    },
  },
  responses: {
    201: requestResponse('The request: `approved` already when the owner works in it alone.'),
    ...problemResponses(400, 401, 403, 404, 409, 422, 429, 502),
  },
});

const approveRequest = createRoute({
  method: 'post',
  path: `${PATH}/approve`,
  tags: ['Backing'],
  summary: 'Approve cancelling the project',
  description:
    'Everyone who works in the project, while the request is open (409 ' +
    '`cancel_request_closed`). The last approval cancels the project and its campaign at once: ' +
    'nothing more is charged, every backer who paid is refunded, less the fee Stripe kept, and ' +
    'the page closes. Approving again changes nothing. A project paid out meanwhile is 409 ' +
    `\`paid_out\`. ${BY_HAND}`,
  request: { params: ProjectParamsSchema, body: decisionBody },
  responses: {
    200: requestResponse('The request: `approved` once yours was the last approval.'),
    ...problemResponses(400, 401, 403, 404, 409, 422, 429, 502),
  },
});

const declineRequest = createRoute({
  method: 'post',
  path: `${PATH}/decline`,
  tags: ['Backing'],
  summary: 'Decline cancelling the project',
  description:
    'Everyone who works in the project, while the request is open (409 ' +
    '`cancel_request_closed`), even after approving it: one decline ends the request. Whoever ' +
    `asked withdraws it instead (409 \`own_request\`). ${BY_HAND}`,
  request: { params: ProjectParamsSchema, body: decisionBody },
  responses: {
    200: requestResponse('The declined request.'),
    ...problemResponses(400, 401, 403, 404, 409, 422, 429, 502),
  },
});

const withdrawRequest = createRoute({
  method: 'post',
  path: `${PATH}/withdraw`,
  tags: ['Backing'],
  summary: 'Withdraw your request to cancel the project',
  description:
    'Whoever asked, while it is open (409 `cancel_request_closed`); anyone else gets 403 ' +
    `\`not_allowed\`. ${BY_HAND}`,
  request: { params: ProjectParamsSchema, body: decisionBody },
  responses: {
    200: requestResponse('The withdrawn request.'),
    ...problemResponses(400, 401, 403, 404, 409, 422, 429, 502),
  },
});

function iso(at: Date | null): string | null {
  return at?.toISOString() ?? null;
}

function toRequest({ request, awaiting }: CancelRequestView): z.infer<typeof CancelRequestSchema> {
  return {
    id: request.id,
    projectId: request.projectId,
    requestedBy: request.requestedBy,
    reason: request.reason,
    status: request.status,
    approvals: request.approvals.map(({ userId, at }) => ({ userId, at: at.toISOString() })),
    awaiting: [...awaiting],
    decidedBy: request.decidedBy,
    decidedAt: iso(request.decidedAt),
    lapseReason: request.lapseReason,
    createdAt: request.createdAt.toISOString(),
    updatedAt: request.updatedAt.toISOString(),
    version: request.version,
  };
}

/** Cancelling a funded project (#99), by everyone who works in it, by hand. */
export function registerCancelRequestRoutes(
  app: OpenAPIHono<AppEnv>,
  cancelRequests: CancelRequestService,
): void {
  app.openapi(getRequest, async (c) => {
    const view = await cancelRequests.get(actorOf(c), c.req.valid('param').projectId);
    return c.json(toRequest(view), 200);
  });

  app.openapi(createRequest, async (c) => {
    const { projectId } = c.req.valid('param');
    const view = await cancelRequests.request(actorOf(c), projectId, c.req.valid('json'));
    return c.json(toRequest(view), 201);
  });

  app.openapi(approveRequest, async (c) => {
    const { projectId } = c.req.valid('param');
    const view = await cancelRequests.approve(actorOf(c), projectId, c.req.valid('json'));
    return c.json(toRequest(view), 200);
  });

  app.openapi(declineRequest, async (c) => {
    const { projectId } = c.req.valid('param');
    const view = await cancelRequests.decline(actorOf(c), projectId, c.req.valid('json'));
    return c.json(toRequest(view), 200);
  });

  app.openapi(withdrawRequest, async (c) => {
    const { projectId } = c.req.valid('param');
    const view = await cancelRequests.withdraw(actorOf(c), projectId, c.req.valid('json'));
    return c.json(toRequest(view), 200);
  });
}
