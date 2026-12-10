import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import { ROLES } from '../../domain/projects.js';
import type { MembershipService, MemberView } from '../../services/memberships.js';
import { actorOf } from '../middleware/authentication.js';
import { problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';

const MemberSchema = z
  .object({
    id: z.uuid().openapi({ description: 'The membership: use it to change or remove the member.' }),
    userId: z.uuid(),
    role: z.enum(ROLES).openapi({
      description:
        '`joining` from being accepted or invited until terms that name them are agreed (#94): ' +
        'until then they read the project, its roles, members and terms, and answer the terms, ' +
        'but not the plan or the work. Then `member`; an owner can make a member an `owner`.',
    }),
    roleId: z.uuid().nullable().openapi({
      description:
        'The role they were picked for, when an owner accepted their application; null otherwise.',
    }),
    joinedAt: z.iso.datetime(),
    displayName: z.string().openapi({ example: 'Ada Lovelace' }),
    handle: z.string().nullable().openapi({ example: 'ada.l' }),
    avatarUrl: z.string().nullable(),
    showOnPage: z.boolean().openapi({
      description:
        'Whether the project page shows the member, as they chose. Owners are on it whatever ' +
        'this says.',
    }),
    payoutReady: z
      .boolean()
      .nullable()
      .openapi({
        description:
          'Whether a payout can pay them now: true once their payout account is enabled (#37). ' +
          'Null when the agreement in force pays them no money, or none is in force yet. No ' +
          'detail of the account is ever shown.',
      }),
  })
  .openapi('Member');

const MemberListSchema = z
  .object({ items: z.array(MemberSchema) })
  .openapi('MemberList', { description: 'Current members, earliest joined first.' });

const ReferralSchema = z
  .object({
    refCode: z.string().openapi({ example: 'K7QM2XRA' }),
    queryParameter: z.literal('ref').openapi({
      description:
        'Public links of the project carry the code as `?ref=<refCode>`; leads, RSVPs and ' +
        'sales that arrive through them are credited to this member.',
    }),
  })
  .openapi('Referral');

const ProjectParamsSchema = z.object({
  projectId: z.uuid().openapi({ param: { name: 'projectId', in: 'path' } }),
});

const MemberParamsSchema = ProjectParamsSchema.extend({
  memberId: z.uuid().openapi({ param: { name: 'memberId', in: 'path' } }),
});

const RoleChangeSchema = z
  .strictObject({
    role: z.enum(['owner', 'member']).openapi({
      description: 'Someone still joining becomes a member by agreeing the terms, never by this.',
    }),
  })
  .openapi('RoleChange');

const MemberChoiceSchema = z
  .strictObject({
    showOnPage: z.boolean().openapi({
      description: 'Whether the project page shows you: your name and picture.',
    }),
  })
  .openapi('MemberChoice');

const OwnershipTransferSchema = z
  .strictObject({
    memberId: z.uuid().openapi({ description: 'The membership that becomes an owner.' }),
  })
  .openapi('OwnershipTransfer');

const listMembers = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/members',
  tags: ['Members'],
  summary: 'List the members',
  request: { params: ProjectParamsSchema },
  responses: {
    200: {
      description: 'The members.',
      content: { 'application/json': { schema: MemberListSchema } },
    },
    ...problemResponses(400, 401, 404, 429, 502),
  },
});

const getMe = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/members/me',
  tags: ['Members'],
  summary: 'You, as a member',
  description:
    'Your membership: whether you are still joining (`role`), and the role you were picked for ' +
    '(`roleId`). Someone joining reads this too.',
  request: { params: ProjectParamsSchema },
  responses: {
    200: {
      description: 'You, as a member.',
      content: { 'application/json': { schema: MemberSchema } },
    },
    ...problemResponses(400, 401, 404, 429, 502),
  },
});

const changeMe = createRoute({
  method: 'patch',
  path: '/api/v1/projects/{projectId}/members/me',
  tags: ['Members'],
  summary: 'Choose whether the project page shows you',
  description:
    'Your own choice, in the web app, off until you turn it on. Taking yourself off the page ' +
    'still works once the project is done; going on it does not (409 `project_done`). Owners ' +
    'are on the page whatever they choose.',
  request: {
    params: ProjectParamsSchema,
    body: { required: true, content: { 'application/json': { schema: MemberChoiceSchema } } },
  },
  responses: {
    200: {
      description: 'You, as a member, with your choice.',
      content: { 'application/json': { schema: MemberSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 409, 429, 502),
  },
});

const changeRole = createRoute({
  method: 'patch',
  path: '/api/v1/projects/{projectId}/members/{memberId}',
  tags: ['Members'],
  summary: "Change a member's role",
  description:
    'Owners only. A project always keeps an owner: the last one cannot become a member (409 ' +
    '`last_owner`). Someone still joining becomes a member by agreeing the terms (409 ' +
    '`member_joining`).',
  request: {
    params: MemberParamsSchema,
    body: { required: true, content: { 'application/json': { schema: RoleChangeSchema } } },
  },
  responses: {
    200: {
      description: 'The member, with the new role.',
      content: { 'application/json': { schema: MemberSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 409, 429, 502),
  },
});

const removeMember = createRoute({
  method: 'delete',
  path: '/api/v1/projects/{projectId}/members/{memberId}',
  tags: ['Members'],
  summary: 'Remove a member',
  description:
    'Owners only. The last owner cannot be removed (409 `last_owner`). What the member did ' +
    'stays credited to them.',
  request: { params: MemberParamsSchema },
  responses: {
    204: { description: 'The membership has ended.' },
    ...problemResponses(400, 401, 403, 404, 409, 429, 502),
  },
});

const leaveProject = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/leave',
  tags: ['Members'],
  summary: 'Leave a project',
  description:
    'Ends your membership. An owner must first make someone else an owner (409 `last_owner`); ' +
    'a done project keeps its members (409 `project_done`).',
  request: { params: ProjectParamsSchema },
  responses: {
    204: { description: 'You are no longer a member.' },
    ...problemResponses(400, 401, 403, 404, 409, 429, 502),
  },
});

const transferOwnership = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/transfer-ownership',
  tags: ['Members'],
  summary: 'Hand the project to another member',
  description:
    'Owners only: the member becomes an owner and you become a member, in one step. Someone ' +
    'still joining cannot take the project over (409 `member_joining`).',
  request: {
    params: ProjectParamsSchema,
    body: {
      required: true,
      content: { 'application/json': { schema: OwnershipTransferSchema } },
    },
  },
  responses: {
    200: {
      description: 'The members after the handover.',
      content: { 'application/json': { schema: MemberListSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 409, 422, 429, 502),
  },
});

const getReferral = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/members/me/referral',
  tags: ['Members'],
  summary: 'Your referral code',
  description: 'Your code in this project. It never changes while you are a member.',
  request: { params: ProjectParamsSchema },
  responses: {
    200: {
      description: 'The code.',
      content: { 'application/json': { schema: ReferralSchema } },
    },
    ...problemResponses(400, 401, 404, 429, 502),
  },
});

function toMember({ membership, user, payoutReady }: MemberView): z.infer<typeof MemberSchema> {
  return {
    id: membership.id,
    userId: user.id,
    role: membership.role,
    roleId: membership.roleId,
    joinedAt: membership.joinedAt.toISOString(),
    displayName: user.displayName,
    handle: user.handle,
    avatarUrl: user.avatarUrl,
    showOnPage: membership.showOnPage,
    payoutReady,
  };
}

export function registerMemberRoutes(app: OpenAPIHono<AppEnv>, members: MembershipService): void {
  app.openapi(listMembers, async (c) => {
    const listings = await members.list(actorOf(c), c.req.valid('param').projectId);
    return c.json({ items: listings.map(toMember) }, 200);
  });

  app.openapi(getMe, async (c) => {
    return c.json(toMember(await members.me(actorOf(c), c.req.valid('param').projectId)), 200);
  });

  // Before `{memberId}`, which would otherwise take `me` for an id and refuse it.
  app.openapi(changeMe, async (c) => {
    const { projectId } = c.req.valid('param');
    const { showOnPage } = c.req.valid('json');
    return c.json(toMember(await members.showOnPage(actorOf(c), projectId, showOnPage)), 200);
  });

  app.openapi(changeRole, async (c) => {
    const { projectId, memberId } = c.req.valid('param');
    const { role } = c.req.valid('json');
    return c.json(toMember(await members.changeRole(actorOf(c), projectId, memberId, role)), 200);
  });

  app.openapi(removeMember, async (c) => {
    const { projectId, memberId } = c.req.valid('param');
    await members.remove(actorOf(c), projectId, memberId);
    return c.body(null, 204);
  });

  app.openapi(leaveProject, async (c) => {
    await members.leave(actorOf(c), c.req.valid('param').projectId);
    return c.body(null, 204);
  });

  app.openapi(transferOwnership, async (c) => {
    const { projectId } = c.req.valid('param');
    const { memberId } = c.req.valid('json');
    const listings = await members.transferOwnership(actorOf(c), projectId, memberId);
    return c.json({ items: listings.map(toMember) }, 200);
  });

  app.openapi(getReferral, async (c) => {
    const referral = await members.referral(actorOf(c), c.req.valid('param').projectId);
    return c.json({ refCode: referral.refCode, queryParameter: 'ref' as const }, 200);
  });
}
