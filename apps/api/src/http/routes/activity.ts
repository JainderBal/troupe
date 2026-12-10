import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import { TYPE_FILTER } from '../../domain/activity.js';
import { EVENT_CHANNELS } from '../../domain/events.js';
import type { ActivityService, ActivityView } from '../../services/activity.js';
import { actorOf } from '../middleware/authentication.js';
import { PageQuerySchema, problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';
import { PersonSchema, toPerson } from './invitations.js';

const AudienceSchema = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('everyone') }),
    z.object({ kind: z.literal('members') }),
    z.object({ kind: z.literal('owners') }),
    z.object({ kind: z.literal('users'), userIds: z.array(z.uuid()) }),
  ])
  .openapi('Audience', {
    description:
      'Who sees it: everyone in the project, those still joining too (news of the project ' +
      'itself: its roles, members, terms and agreements); the members, owners included (the ' +
      'work); the owners only; or the people named (a member who left and the members who ' +
      'stayed, for example).',
  });

const ActivitySchema = z
  .object({
    id: z.uuid().openapi({ description: 'The id of the event it records.' }),
    projectId: z.uuid(),
    type: z.string().openapi({
      description:
        'What happened, `<subject>.<verb>`: `project.created`, `invitation.sent`, ' +
        '`member.joining`, `member.joined`, `terms.proposed`, `agreement.created`, ' +
        '`project.activated` and more.',
      example: 'terms.proposed',
    }),
    actor: PersonSchema.nullable().openapi({
      description:
        'Who did it. A deleted account shows as "Deleted user"; null only if the account is gone.',
    }),
    via: z.enum(EVENT_CHANNELS).openapi({
      description:
        "How: `web` in the app, `claude_code` through the person's own Claude Code, or " +
        '`system` when Troupe did it for them (an invitation expiring, an account deleted).',
    }),
    object: z
      .object({
        kind: z.string().openapi({
          description:
            '`project`, `membership`, `invitation`, `proposal` (of terms), `agreement`, `task`, ' +
            '`asset`, `task_proposal` or `role`, and more as Troupe grows.',
          example: 'proposal',
        }),
        id: z.uuid(),
      })
      .nullable()
      .openapi({ description: 'What it is about, to link to; null when it names nothing.' }),
    data: z.record(z.string(), z.unknown()).openapi({
      description:
        "The event's facts, by type: ids, a title, a version, the fields that changed. " +
        'Never secrets.',
      example: { proposalId: '0190b5c4-7f5e-7a3c-9d2e-6c1f0a8b4e21', version: 2 },
    }),
    audience: AudienceSchema,
    createdAt: z.iso.datetime(),
  })
  .openapi('Activity');

const ActivityPageSchema = z
  .object({ items: z.array(ActivitySchema), nextCursor: z.string().nullable() })
  .openapi('ActivityPage');

const ProjectParamsSchema = z.object({
  projectId: z.uuid().openapi({ param: { name: 'projectId', in: 'path' } }),
});

const ActivityQuerySchema = PageQuerySchema.extend({
  type: z.string().max(100).regex(TYPE_FILTER).optional().openapi({
    description: 'Only this type (`terms.proposed`), or every type of a subject (`terms`).',
    example: 'terms',
  }),
  actorId: z.uuid().optional().openapi({ description: 'Only what this person did.' }),
});

const listActivity = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/activity',
  tags: ['Activity'],
  summary: "A project's activity",
  description:
    'What happened in the project, newest first, as far as you may see it: owners also see ' +
    'invitations; private entries show only to the people they are for. Entries appear a ' +
    'moment after the change, once the event is relayed.',
  request: { params: ProjectParamsSchema, query: ActivityQuerySchema },
  responses: {
    200: {
      description: 'A page of activity.',
      content: { 'application/json': { schema: ActivityPageSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 422, 429, 502),
  },
});

function toActivity({ activity, actor }: ActivityView): z.infer<typeof ActivitySchema> {
  return {
    id: activity.id,
    projectId: activity.projectId,
    type: activity.type,
    actor: toPerson(actor),
    via: activity.via,
    object: activity.object,
    data: activity.data,
    audience:
      activity.audience.kind === 'users'
        ? { kind: 'users', userIds: [...activity.audience.userIds] }
        : { kind: activity.audience.kind },
    createdAt: activity.createdAt.toISOString(),
  };
}

export function registerActivityRoutes(app: OpenAPIHono<AppEnv>, activity: ActivityService): void {
  app.openapi(listActivity, async (c) => {
    const { projectId } = c.req.valid('param');
    const page = await activity.list(actorOf(c), projectId, c.req.valid('query'));
    return c.json({ items: page.items.map(toActivity), nextCursor: page.nextCursor }, 200);
  });
}
