import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import type { Context } from 'hono';
import { INVITATION_STATUSES } from '../../domain/invitations.js';
import type { User } from '../../domain/users.js';
import type {
  InvitationService,
  InvitationView,
  SentInvitationView,
} from '../../services/invitations.js';
import { actorOf } from '../middleware/authentication.js';
import { PUBLIC } from '../openapi.js';
import { PageQuerySchema, problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';

export const PersonSchema = z
  .object({
    userId: z.uuid(),
    displayName: z.string(),
    handle: z.string().nullable(),
    avatarUrl: z.string().nullable(),
  })
  .openapi('Person');

const InvitationSchema = z
  .object({
    id: z.uuid(),
    project: z.object({ id: z.uuid(), title: z.string() }),
    status: z.enum(INVITATION_STATUSES).openapi({
      description:
        '`suggested` by a member until an owner approves it; `pending` once sent; then ' +
        '`accepted`, `declined`, `revoked` or `expired`.',
    }),
    invitee: PersonSchema.nullable().openapi({
      description: 'The invited creator; null for an email invitation nobody has claimed.',
    }),
    inviteeEmail: z.string().nullable().openapi({
      description: 'The address an email invitation went to.',
      example: 'grace@example.com',
    }),
    sentBy: PersonSchema.nullable().openapi({
      description: 'The owner who sent it; null while it is a suggestion.',
    }),
    suggestedBy: PersonSchema.nullable().openapi({
      description: "The member who suggested it, when it began as a member's suggestion.",
    }),
    expiresAt: z.iso.datetime(),
    createdAt: z.iso.datetime(),
    respondedAt: z.iso.datetime().nullable(),
  })
  .openapi('Invitation');

const SentInvitationSchema = InvitationSchema.extend({
  link: z
    .url()
    .nullable()
    .openapi({
      description:
        "The invitation's link, for an owner to pass on themselves, only while this server sends " +
        'no email; otherwise null, as for an invitation by handle or a suggestion. Only the ' +
        'invited address can claim it. A response with a link is `Cache-Control: no-store`: a ' +
        'retry with the same `Idempotency-Key` is refused rather than shown it again.',
      example: 'https://app.troupe.example/invitations/claim#token=…',
    }),
}).openapi('SentInvitation');

const InvitationPageSchema = z
  .object({ items: z.array(InvitationSchema), nextCursor: z.string().nullable() })
  .openapi('InvitationPage');

const InvitationListSchema = z
  .object({ items: z.array(InvitationSchema) })
  .openapi('InvitationList');

const NewInvitationSchema = z
  .strictObject({
    handle: z.string().optional().openapi({ example: 'grace' }),
    email: z.string().optional().openapi({ example: 'grace@example.com' }),
  })
  .openapi('NewInvitation', {
    description:
      'Exactly one of a handle (an existing creator) or an email address (anyone; they claim ' +
      'it after signing in with that verified address).',
  });

const TokenSchema = z
  .strictObject({
    token: z.string().min(16).max(128).openapi({
      description: 'The token from the invitation link (after `#token=`).',
    }),
  })
  .openapi('InvitationToken');

const InvitationPreviewSchema = z
  .object({
    projectTitle: z.string(),
    inviterName: z.string(),
    emailHint: z.string().openapi({
      description: 'The invited address, shortened: sign up or in with it to claim.',
      example: 'g…@example.com',
    }),
    expiresAt: z.iso.datetime(),
  })
  .openapi('InvitationPreview');

const ProjectParamsSchema = z.object({
  projectId: z.uuid().openapi({ param: { name: 'projectId', in: 'path' } }),
});
const ProjectInvitationParamsSchema = ProjectParamsSchema.extend({
  invitationId: z.uuid().openapi({ param: { name: 'invitationId', in: 'path' } }),
});
const InvitationParamsSchema = z.object({
  invitationId: z.uuid().openapi({ param: { name: 'invitationId', in: 'path' } }),
});

const invitationResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: InvitationSchema } },
});

const sentInvitationResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: SentInvitationSchema } },
});

const createInvitation = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/invitations',
  tags: ['Invitations'],
  summary: 'Invite a creator',
  description:
    "An owner's invitation is sent at once (by email, too). A member's becomes a suggestion " +
    'that an owner approves. One open invitation per person; at most 20 open per project.',
  request: {
    params: ProjectParamsSchema,
    body: { required: true, content: { 'application/json': { schema: NewInvitationSchema } } },
  },
  responses: {
    201: sentInvitationResponse('The invitation, `pending` or `suggested`.'),
    ...problemResponses(400, 401, 403, 404, 409, 422, 429, 502),
  },
});

const listProjectInvitations = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/invitations',
  tags: ['Invitations'],
  summary: "List a project's invitations",
  request: {
    params: ProjectParamsSchema,
    query: PageQuerySchema.extend({ status: z.enum(INVITATION_STATUSES).optional() }),
  },
  responses: {
    200: {
      description: 'Newest first.',
      content: { 'application/json': { schema: InvitationPageSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 422, 429, 502),
  },
});

function ownerAction<
  Response extends
    ReturnType<typeof invitationResponse> | ReturnType<typeof sentInvitationResponse>,
>(action: 'approve' | 'revoke' | 'resend', summary: string, description: string, ok: Response) {
  return createRoute({
    method: 'post',
    path: `/api/v1/projects/{projectId}/invitations/{invitationId}/${action}`,
    tags: ['Invitations'],
    summary,
    description,
    request: { params: ProjectInvitationParamsSchema },
    responses: {
      200: ok,
      ...problemResponses(400, 401, 403, 404, 409, 410, 429, 502),
    },
  });
}

const approveInvitation = ownerAction(
  'approve',
  "Send a member's suggestion",
  'Owners only: the suggestion becomes a pending invitation and is sent.',
  sentInvitationResponse('The invitation, sent.'),
);
const revokeInvitation = ownerAction(
  'revoke',
  'Withdraw an invitation',
  'Owners only: an open invitation or suggestion is withdrawn; its link stops working.',
  invitationResponse('The invitation.'),
);
const resendInvitation = ownerAction(
  'resend',
  'Send an invitation again',
  'Owners only: a pending or expired invitation is sent again with a new link and expiry.',
  sentInvitationResponse('The invitation, sent again.'),
);

const listMyInvitations = createRoute({
  method: 'get',
  path: '/api/v1/me/invitations',
  tags: ['Invitations'],
  summary: 'Invitations waiting for you',
  responses: {
    200: {
      description: 'Pending invitations addressed to you, newest first.',
      content: { 'application/json': { schema: InvitationListSchema } },
    },
    ...problemResponses(401, 429, 502),
  },
});

function inviteeAction(action: 'accept' | 'decline', summary: string, description: string) {
  return createRoute({
    method: 'post',
    path: `/api/v1/invitations/{invitationId}/${action}`,
    tags: ['Invitations'],
    summary,
    description,
    request: { params: InvitationParamsSchema },
    responses: {
      200: invitationResponse('The answered invitation.'),
      ...problemResponses(400, 401, 403, 404, 409, 410, 429, 502),
    },
  });
}

const acceptInvitation = inviteeAction(
  'accept',
  'Accept an invitation',
  'Joins the project as a member. An expired invitation is a 410; one already answered or ' +
    'withdrawn is a 409.',
);
const declineInvitation = inviteeAction('decline', 'Decline an invitation', 'Turns it down.');

const previewInvitation = createRoute({
  method: 'post',
  path: '/api/v1/public/invitations/preview',
  tags: ['Invitations'],
  summary: 'What an invitation link is for',
  description:
    'For the page an invitation link opens, before sign-in: the project, who sent it and a hint ' +
    'of the address. The token travels in the body, never in a URL that could be logged.',
  security: PUBLIC,
  request: {
    body: { required: true, content: { 'application/json': { schema: TokenSchema } } },
  },
  responses: {
    200: {
      description: 'The invitation.',
      content: { 'application/json': { schema: InvitationPreviewSchema } },
    },
    ...problemResponses(400, 404, 409, 410, 429),
  },
});

const claimInvitation = createRoute({
  method: 'post',
  path: '/api/v1/invitations/claim',
  tags: ['Invitations'],
  summary: 'Claim an email invitation',
  description:
    'Attaches the invitation to you when your verified email is the one it was sent to (403 ' +
    '`email_mismatch` or `email_unverified` otherwise). Then accept or decline it.',
  request: {
    body: { required: true, content: { 'application/json': { schema: TokenSchema } } },
  },
  responses: {
    200: invitationResponse('The invitation, now yours.'),
    ...problemResponses(400, 401, 403, 404, 409, 410, 429, 502),
  },
});

export function toPerson(user: User | null): z.infer<typeof PersonSchema> | null {
  if (user === null) return null;
  return {
    userId: user.id,
    displayName: user.displayName,
    handle: user.handle,
    avatarUrl: user.avatarUrl,
  };
}

/**
 * An invitation just sent, with its link while email is off. A link carries the invitation's
 * token, so the response is never stored: not by a cache, nor by the idempotency store.
 */
function sentInvitation(
  c: Context<AppEnv>,
  view: SentInvitationView,
): z.infer<typeof SentInvitationSchema> {
  if (view.link !== null) c.header('Cache-Control', 'no-store');
  return { ...toInvitation(view), link: view.link };
}

function toInvitation(view: InvitationView): z.infer<typeof InvitationSchema> {
  const { invitation } = view;
  return {
    id: invitation.id,
    project: view.project,
    status: invitation.status,
    invitee: toPerson(view.invitee),
    inviteeEmail: invitation.inviteeEmail,
    sentBy: toPerson(view.sender),
    suggestedBy: toPerson(view.suggester),
    expiresAt: invitation.expiresAt.toISOString(),
    createdAt: invitation.createdAt.toISOString(),
    respondedAt: invitation.respondedAt?.toISOString() ?? null,
  };
}

export function registerInvitationRoutes(
  app: OpenAPIHono<AppEnv>,
  invitations: InvitationService,
): void {
  app.openapi(createInvitation, async (c) => {
    const { projectId } = c.req.valid('param');
    const view = await invitations.create(actorOf(c), projectId, c.req.valid('json'));
    return c.json(sentInvitation(c, view), 201);
  });

  app.openapi(listProjectInvitations, async (c) => {
    const { projectId } = c.req.valid('param');
    const page = await invitations.listForProject(actorOf(c), projectId, c.req.valid('query'));
    return c.json({ items: page.items.map(toInvitation), nextCursor: page.nextCursor }, 200);
  });

  app.openapi(approveInvitation, async (c) => {
    const { projectId, invitationId } = c.req.valid('param');
    const view = await invitations.approve(actorOf(c), projectId, invitationId);
    return c.json(sentInvitation(c, view), 200);
  });

  app.openapi(revokeInvitation, async (c) => {
    const { projectId, invitationId } = c.req.valid('param');
    return c.json(toInvitation(await invitations.revoke(actorOf(c), projectId, invitationId)), 200);
  });

  app.openapi(resendInvitation, async (c) => {
    const { projectId, invitationId } = c.req.valid('param');
    const view = await invitations.resend(actorOf(c), projectId, invitationId);
    return c.json(sentInvitation(c, view), 200);
  });

  app.openapi(listMyInvitations, async (c) => {
    const mine = await invitations.listMine(actorOf(c));
    return c.json({ items: mine.map(toInvitation) }, 200);
  });

  app.openapi(acceptInvitation, async (c) => {
    const { invitationId } = c.req.valid('param');
    return c.json(toInvitation(await invitations.accept(actorOf(c), invitationId)), 200);
  });

  app.openapi(declineInvitation, async (c) => {
    const { invitationId } = c.req.valid('param');
    return c.json(toInvitation(await invitations.decline(actorOf(c), invitationId)), 200);
  });

  app.openapi(previewInvitation, async (c) => {
    const preview = await invitations.preview(c.req.valid('json').token);
    return c.json({ ...preview, expiresAt: preview.expiresAt.toISOString() }, 200);
  });

  app.openapi(claimInvitation, async (c) => {
    const view = await invitations.claim(actorOf(c), c.req.valid('json').token);
    return c.json(toInvitation(view), 200);
  });
}
