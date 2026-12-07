import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import { CHANNEL_KINDS } from '../../domain/chat.js';
import type { ChannelUnread, ProjectUnread, UnreadSummary } from '../../domain/reads.js';
import type { ReadService, ReadState } from '../../services/reads.js';
import { actorOf } from '../middleware/authentication.js';
import { problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';

const unread = z.number().int().openapi({
  description: 'Messages after where you read, since you joined: not deleted, not typed by you.',
  example: 3,
});
const mentions = z.number().int().openapi({
  description: 'How many of those mention you.',
  example: 1,
});

const ReadStateSchema = z
  .object({
    channelId: z.uuid(),
    lastReadMessageId: z.uuid().nullable().openapi({
      description: 'The last message you have read there; null while you have read none.',
    }),
    lastReadMessageAt: z.iso.datetime().nullable().openapi({
      description: "That message's time: everything up to it, by time and then id, is read.",
    }),
  })
  .openapi('ReadState');

const MarkReadSchema = z
  .strictObject({
    messageId: z
      .uuid()
      .optional()
      .openapi({
        description:
          'Read up to this message of the channel (404 `message_not_found` if it is not one). ' +
          "Leave it out, or send no body, to read up to the channel's latest.",
      }),
  })
  .openapi('MarkRead');

const ChannelUnreadSchema = z
  .object({
    channelId: z.uuid(),
    kind: z.enum(CHANNEL_KINDS),
    taskId: z.uuid().nullable().openapi({ description: 'The task whose thread it is.' }),
    unread,
    mentions,
  })
  .openapi('ChannelUnread');

const ProjectUnreadSchema = z
  .object({
    projectId: z.uuid(),
    unread,
    mentions,
    channels: z.array(ChannelUnreadSchema).openapi({
      description: "The project's channel, your lane, then the task threads.",
    }),
  })
  .openapi('ProjectUnread');

const UnreadSummarySchema = z
  .object({
    unread,
    mentions,
    projects: z.array(ProjectUnreadSchema).openapi({
      description: 'Each project you are in with anything unread, by id; none when all is read.',
    }),
  })
  .openapi('UnreadSummary');

const ProjectParamsSchema = z.object({
  projectId: z.uuid().openapi({ param: { name: 'projectId', in: 'path' } }),
});
const ChannelParamsSchema = ProjectParamsSchema.extend({
  channelId: z.uuid().openapi({ param: { name: 'channelId', in: 'path' } }),
});

const PERSON_ONLY =
  'You only: your Claude Code reads chat without marking it read (403 `agent_not_allowed`). A ' +
  'marker never moves back, so a tab left open on older messages does not unread newer ones.';

const markRead = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/channels/{channelId}/read',
  tags: ['Chat'],
  summary: 'Mark a channel read',
  description:
    `Up to a message, or the channel's latest. ${PERSON_ONLY} A channel you do not see is 404 ` +
    '`channel_not_found`. Done projects can still be read.',
  request: {
    params: ChannelParamsSchema,
    body: { required: false, content: { 'application/json': { schema: MarkReadSchema } } },
  },
  responses: {
    200: {
      description: 'Where you have read the channel up to.',
      content: { 'application/json': { schema: ReadStateSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 429, 502),
  },
});

const markAllRead = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/channels/read',
  tags: ['Chat'],
  summary: "Mark the project's chat read",
  description: `Every channel you see, up to its latest message. ${PERSON_ONLY}`,
  request: { params: ProjectParamsSchema },
  responses: {
    204: { description: 'All read.' },
    ...problemResponses(400, 401, 403, 404, 429, 502),
  },
});

const getUnread = createRoute({
  method: 'get',
  path: '/api/v1/me/unread',
  tags: ['Chat'],
  summary: 'What is unread for you',
  description:
    'Across the projects you are in, by project and channel, with how many messages mention ' +
    'you. What you typed yourself is never unread; what your own Claude Code wrote is, until you read it.',
  responses: {
    200: {
      description: 'Your unread messages.',
      content: { 'application/json': { schema: UnreadSummarySchema } },
    },
    ...problemResponses(401, 429, 502),
  },
});

function toReadState({ channelId, marker }: ReadState): z.infer<typeof ReadStateSchema> {
  return {
    channelId,
    lastReadMessageId: marker?.lastReadMessageId ?? null,
    lastReadMessageAt: marker?.lastReadMessageAt.toISOString() ?? null,
  };
}

function toChannelUnread(channel: ChannelUnread): z.infer<typeof ChannelUnreadSchema> {
  const { channelId, kind, taskId } = channel;
  return { channelId, kind, taskId, unread: channel.unread, mentions: channel.mentions };
}

function toProjectUnread(project: ProjectUnread): z.infer<typeof ProjectUnreadSchema> {
  return {
    projectId: project.projectId,
    unread: project.unread,
    mentions: project.mentions,
    channels: project.channels.map(toChannelUnread),
  };
}

function toUnreadSummary(summary: UnreadSummary): z.infer<typeof UnreadSummarySchema> {
  return {
    unread: summary.unread,
    mentions: summary.mentions,
    projects: summary.projects.map(toProjectUnread),
  };
}

export function registerReadRoutes(app: OpenAPIHono<AppEnv>, reads: ReadService): void {
  app.openapi(markRead, async (c) => {
    const { projectId, channelId } = c.req.valid('param');
    const state = await reads.markRead(actorOf(c), projectId, channelId, c.req.valid('json'));
    return c.json(toReadState(state), 200);
  });

  app.openapi(markAllRead, async (c) => {
    await reads.markAllRead(actorOf(c), c.req.valid('param').projectId);
    return c.body(null, 204);
  });

  app.openapi(getUnread, async (c) => {
    return c.json(toUnreadSummary(await reads.unread(actorOf(c))), 200);
  });
}
