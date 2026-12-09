import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import {
  CHANNEL_KINDS,
  MAX_MENTIONS,
  MAX_MESSAGE_ATTACHMENTS,
  MAX_MESSAGE_LENGTH,
} from '../../domain/chat.js';
import { EVENT_CHANNELS } from '../../domain/events.js';
import {
  type ChannelView,
  type ChatService,
  MAX_LISTED_THREADS,
  type MessageView,
} from '../../services/chat.js';
import { actorOf } from '../middleware/authentication.js';
import { PageQuerySchema, problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';
import {
  ETagHeaderSchema,
  IfMatchHeaderSchema,
  setETag,
  versionFromIfMatch,
} from '../versioning.js';
import { AssetSchema, toAsset } from './assets.js';
import { PersonSchema, toPerson } from './invitations.js';

const ChannelSchema = z
  .object({
    id: z.uuid(),
    projectId: z.uuid(),
    kind: z.enum(CHANNEL_KINDS).openapi({
      description:
        "`project`: the project's group chat. `task`: a task's thread. Every member sees " +
        "both. `lane`: your private channel, for you and your own Claude Code; nobody else's " +
        'lane is ever listed or readable.',
      example: 'project',
    }),
    taskId: z.uuid().nullable().openapi({ description: 'The task whose thread it is.' }),
    taskTitle: z.string().nullable().openapi({
      description: "The task's title, to name its thread by.",
      example: 'Edit the trailer',
    }),
    ownerId: z.uuid().nullable().openapi({ description: 'Whose lane it is: always yours.' }),
    createdAt: z.iso.datetime(),
    lastMessageAt: z.iso.datetime().nullable().openapi({
      description: 'When its latest message was posted; null while it has none.',
    }),
  })
  .openapi('Channel');

const ChannelListSchema = z.object({ items: z.array(ChannelSchema) }).openapi('ChannelList');

const MessageSchema = z
  .object({
    id: z.uuid(),
    projectId: z.uuid(),
    channelId: z.uuid(),
    author: PersonSchema.nullable().openapi({
      description:
        'Who wrote it. A deleted account shows as "Deleted user"; null for a message Troupe ' +
        'posted.',
    }),
    body: z.string().nullable().openapi({
      description: 'Markdown; null once deleted. Render it as untrusted text.',
      example: '**Cut 2** is up, @grace',
    }),
    mentions: z.array(z.uuid()).openapi({
      description:
        'The members it mentions by @handle, by user id, in the order they first appear: only ' +
        'members who see the channel. Empty once deleted.',
    }),
    attachments: z.array(AssetSchema).openapi({
      description:
        'The files and links it carries, in the order attached; any deleted since are left ' +
        'out. Empty once deleted.',
    }),
    via: z.enum(EVENT_CHANNELS).openapi({
      description:
        "How it was written: `web` in the app, `claude_code` by the author's own Claude Code, " +
        '`system` by Troupe.',
    }),
    createdAt: z.iso.datetime(),
    editedAt: z.iso.datetime().nullable().openapi({ description: 'When it was last edited.' }),
    deletedAt: z.iso.datetime().nullable().openapi({
      description: 'When it was deleted. A deleted message keeps its place in the conversation.',
    }),
    deletedBy: z.uuid().nullable().openapi({
      description: 'Who deleted it: its author, or an owner moderating.',
    }),
    version: z.number().int().openapi({
      description: 'Also sent as the ETag: send it back in If-Match to edit the message.',
      example: 1,
    }),
  })
  .openapi('Message');

const MessagePageSchema = z
  .object({ items: z.array(MessageSchema), nextCursor: z.string().nullable() })
  .openapi('MessagePage');

const BODY_DESCRIPTION =
  `Markdown, up to ${MAX_MESSAGE_LENGTH.toLocaleString('en')} characters. An @handle mentions ` +
  `the member it names if they see the channel (up to ${MAX_MENTIONS}); inside code it is plain ` +
  'text.';

const MessageTextSchema = z
  .strictObject({
    body: z.string().openapi({
      description:
        `${BODY_DESCRIPTION} Blank is refused (422 \`message_invalid\`) unless the message ` +
        'carries files or links.',
      example: 'Cut 2 is up, @grace',
    }),
  })
  .openapi('MessageText');

const NewMessageSchema = z
  .strictObject({
    body: z.string().openapi({
      description: `${BODY_DESCRIPTION} Blank is fine with \`assetIds\`, refused without.`,
      example: 'Cut 2 is up, @grace',
    }),
    assetIds: z
      .array(z.uuid())
      .max(100)
      .optional()
      .openapi({
        description:
          `Ready files and links of the project to attach, up to ${MAX_MESSAGE_ATTACHMENTS}. ` +
          'Any other id is 422 `message_invalid` (`asset_not_found`).',
      }),
  })
  .openapi('NewMessage');

const ProjectParamsSchema = z.object({
  projectId: z.uuid().openapi({ param: { name: 'projectId', in: 'path' } }),
});
const ChannelParamsSchema = ProjectParamsSchema.extend({
  channelId: z.uuid().openapi({ param: { name: 'channelId', in: 'path' } }),
});
const MessageParamsSchema = ChannelParamsSchema.extend({
  messageId: z.uuid().openapi({ param: { name: 'messageId', in: 'path' } }),
});

const ChannelsQuerySchema = z.object({
  taskId: z.uuid().optional().openapi({
    description: "Only this task's thread, opened if nobody had yet (404 `task_not_found`).",
  }),
});

const messageResponse = (description: string) => ({
  description,
  headers: ETagHeaderSchema,
  content: { 'application/json': { schema: MessageSchema } },
});

const UNSEEN =
  "A channel you do not see, such as someone else's lane, is 404 `channel_not_found`, like one " +
  'that does not exist.';

const listChannels = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/channels',
  tags: ['Chat'],
  summary: 'The chat channels you see',
  description:
    "The project's channel, then your lane, then the task threads people have talked in, the " +
    `most recently active first (up to ${MAX_LISTED_THREADS}). With \`taskId\`, that task's ` +
    'thread alone. Channels open the first time they are listed.',
  request: { params: ProjectParamsSchema, query: ChannelsQuerySchema },
  responses: {
    200: {
      description: 'The channels.',
      content: { 'application/json': { schema: ChannelListSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 429, 502),
  },
});

const listMessages = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/channels/{channelId}/messages',
  tags: ['Chat'],
  summary: "A channel's messages",
  description: `Newest first, deleted ones included without their words. ${UNSEEN}`,
  request: { params: ChannelParamsSchema, query: PageQuerySchema },
  responses: {
    200: {
      description: 'A page of messages.',
      content: { 'application/json': { schema: MessagePageSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 422, 429, 502),
  },
});

const postMessage = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/channels/{channelId}/messages',
  tags: ['Chat'],
  summary: 'Post a message',
  description:
    `Any member, in a channel they see. ${UNSEEN} A done project's chat is read-only (409 ` +
    '`project_done`). Send an Idempotency-Key so a retry does not post it twice.',
  request: {
    params: ChannelParamsSchema,
    body: { required: true, content: { 'application/json': { schema: NewMessageSchema } } },
  },
  responses: {
    201: messageResponse('The message as posted.'),
    ...problemResponses(400, 401, 403, 404, 409, 422, 429, 502),
  },
});

const editMessage = createRoute({
  method: 'patch',
  path: '/api/v1/projects/{projectId}/channels/{channelId}/messages/{messageId}',
  tags: ['Chat'],
  summary: 'Edit a message',
  description:
    'Its author only, owners included (403 `not_allowed` for anyone else), against the version ' +
    'they last loaded (If-Match). Its mentions follow the new words; its files and links stay. ' +
    'The same words change nothing. A deleted message is 409 `message_deleted`.',
  request: {
    params: MessageParamsSchema,
    headers: IfMatchHeaderSchema,
    body: { required: true, content: { 'application/json': { schema: MessageTextSchema } } },
  },
  responses: {
    200: messageResponse('The message as it reads now.'),
    ...problemResponses(400, 401, 403, 404, 409, 412, 422, 429, 502),
  },
});

const deleteMessage = createRoute({
  method: 'delete',
  path: '/api/v1/projects/{projectId}/channels/{channelId}/messages/{messageId}',
  tags: ['Chat'],
  summary: 'Delete a message',
  description:
    "Its author, or an owner in the project's channel and the task threads (403 `not_allowed` " +
    'for anyone else). Its words and mentions go; its place stays. Deleting it again changes ' +
    'nothing.',
  request: { params: MessageParamsSchema },
  responses: {
    204: { description: 'The message is deleted.' },
    ...problemResponses(400, 401, 403, 404, 409, 429, 502),
  },
});

function toChannel({ channel, taskTitle }: ChannelView): z.infer<typeof ChannelSchema> {
  return {
    id: channel.id,
    projectId: channel.projectId,
    kind: channel.kind,
    taskId: channel.taskId,
    taskTitle,
    ownerId: channel.ownerId,
    createdAt: channel.createdAt.toISOString(),
    lastMessageAt: channel.lastMessageAt?.toISOString() ?? null,
  };
}

function toMessage({ message, author, attachments }: MessageView): z.infer<typeof MessageSchema> {
  return {
    id: message.id,
    projectId: message.projectId,
    channelId: message.channelId,
    author: toPerson(author),
    body: message.deletedAt === null ? message.body : null,
    mentions: [...message.mentions],
    attachments: attachments.map(toAsset),
    via: message.via,
    createdAt: message.createdAt.toISOString(),
    editedAt: message.editedAt?.toISOString() ?? null,
    deletedAt: message.deletedAt?.toISOString() ?? null,
    deletedBy: message.deletedBy,
    version: message.version,
  };
}

export function registerChatRoutes(app: OpenAPIHono<AppEnv>, chat: ChatService): void {
  app.openapi(listChannels, async (c) => {
    const { projectId } = c.req.valid('param');
    const channels = await chat.channels(actorOf(c), projectId, c.req.valid('query'));
    return c.json({ items: channels.map(toChannel) }, 200);
  });

  app.openapi(listMessages, async (c) => {
    const { projectId, channelId } = c.req.valid('param');
    const page = await chat.messages(actorOf(c), projectId, channelId, c.req.valid('query'));
    return c.json({ items: page.items.map(toMessage), nextCursor: page.nextCursor }, 200);
  });

  app.openapi(postMessage, async (c) => {
    const { projectId, channelId } = c.req.valid('param');
    const view = await chat.post(actorOf(c), projectId, channelId, c.req.valid('json'));
    setETag(c, view.message.version);
    return c.json(toMessage(view), 201);
  });

  app.openapi(editMessage, async (c) => {
    const version = versionFromIfMatch(c.req.valid('header')['if-match']);
    const { projectId, channelId, messageId } = c.req.valid('param');
    const view = await chat.edit(
      actorOf(c),
      projectId,
      channelId,
      messageId,
      version,
      c.req.valid('json'),
    );
    setETag(c, view.message.version);
    return c.json(toMessage(view), 200);
  });

  app.openapi(deleteMessage, async (c) => {
    const { projectId, channelId, messageId } = c.req.valid('param');
    await chat.delete(actorOf(c), projectId, channelId, messageId);
    return c.body(null, 204);
  });
}
