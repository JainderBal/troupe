import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import type { Context } from 'hono';
import { type SSEMessage, streamSSE } from 'hono/streaming';
import { type DomainEvent, EVENT_CHANNELS } from '../../domain/events.js';
import { STREAM_END_REASONS, TICKET_TTL_MS } from '../../domain/realtime.js';
import type {
  RealtimeService,
  RealtimeStream,
  StreamMessage,
  StreamTarget,
} from '../../services/realtime.js';
import { actorOf } from '../middleware/authentication.js';
import { PUBLIC } from '../openapi.js';
import { problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';

const position = z.number().int().openapi({
  description: 'The number of the last event the stream handled: resume after it.',
  example: 42,
});

const StreamTicketSchema = z
  .object({
    ticket: z.string().openapi({ description: 'Shown once. Opens one stream.' }),
    expiresAt: z.iso.datetime().openapi({
      description: `Open the stream before this, ${TICKET_TTL_MS / 1_000} seconds from now.`,
    }),
  })
  .openapi('StreamTicket');

const StreamReadySchema = z
  .object({
    stream: z.string().openapi({ example: 'project:0190b5c4-7f5e-7a3c-9d2e-6c1f0a8b4e21' }),
    position,
    reset: z.boolean().openapi({
      description:
        'You cannot catch up from `lastEventId` (the events were deleted, or it is not a number ' +
        'the stream reached): load what you show again, then follow the stream from here.',
    }),
    heartbeatMs: z.number().int().openapi({
      description: 'How often an idle stream sends `heartbeat`: if none comes, reconnect.',
      example: 25_000,
    }),
  })
  .openapi('StreamReady');

const RealtimeEventSchema = z
  .object({
    sequence: z.number().int().openapi({
      description: "The event's number in this stream, also the message's `id`.",
      example: 43,
    }),
    id: z.uuid().openapi({ description: "The event's id, as in the activity feed." }),
    type: z.string().openapi({
      description: 'What happened, `<subject>.<verb>`: `message.posted`, `task.updated`, ...',
      example: 'message.posted',
    }),
    projectId: z.uuid().nullable(),
    actorId: z.uuid().openapi({ description: 'Who did it.' }),
    via: z.enum(EVENT_CHANNELS).openapi({
      description: 'How: in the web app, through their own Claude Code, or Troupe for them.',
    }),
    payload: z.record(z.string(), z.unknown()).openapi({
      description: "The event's facts, by type: ids and the fields that changed. Never secrets.",
    }),
    occurredAt: z.iso.datetime(),
  })
  .openapi('RealtimeEvent');

const StreamHeartbeatSchema = z.object({ position }).openapi('StreamHeartbeat');

const StreamClosedSchema = z
  .object({
    position,
    reason: z.enum(STREAM_END_REASONS).openapi({
      description:
        '`access_ended`: you left the project, or it was deleted; do not reconnect. `expired` ' +
        '(after 15 minutes) or `shutdown`: reconnect with a new ticket and `lastEventId`.',
    }),
  })
  .openapi('StreamClosed');

const StreamQuerySchema = z.object({
  ticket: z
    .string()
    .min(1)
    .max(128)
    .openapi({ description: 'From `POST /api/v1/realtime/tickets`. Used up by this request.' }),
  lastEventId: z
    .string()
    .max(32)
    .optional()
    .openapi({
      description:
        'Resume after this event: the `id` of the last message you received. Leave it out to ' +
        'start from now. The `Last-Event-ID` header works too.',
      example: '42',
    }),
});

const STREAM_DESCRIPTION =
  'Server-sent events. `EventSource` cannot send your session token, so ask ' +
  '`POST /api/v1/realtime/tickets` for a ticket and put it in the URL; every connection, ' +
  'reconnects included, needs a new one (a used ticket is 401 `ticket_invalid`). Messages, each ' +
  'with JSON `data` and an `id` to resume after:\n\n' +
  '- `ready` (`StreamReady`) first.\n' +
  '- Unnamed `message`s (`RealtimeEvent`): each event you may see, once and in order.\n' +
  '- `heartbeat` (`StreamHeartbeat`) when idle.\n' +
  '- `closed` (`StreamClosed`) when the server ends the stream; close the `EventSource`.\n\n' +
  'If the connection drops, open a new one with a new ticket and `lastEventId`.';

const streamResponses = {
  200: {
    description: 'The stream, as `text/event-stream`.',
    content: { 'text/event-stream': { schema: z.string() } },
  },
  ...problemResponses(400, 401, 404, 422, 429, 502),
};

const issueTicket = createRoute({
  method: 'post',
  path: '/api/v1/realtime/tickets',
  tags: ['Realtime'],
  summary: 'Get a ticket to open a live stream',
  description:
    'Single use, valid for 30 seconds. Only for the web app: your Claude Code gets 403 ' +
    '`agent_not_allowed`.',
  responses: {
    201: {
      description: 'A new ticket.',
      content: { 'application/json': { schema: StreamTicketSchema } },
    },
    ...problemResponses(401, 403, 429, 502),
  },
});

const followProject = createRoute({
  method: 'get',
  path: '/api/v1/realtime/projects/{projectId}/stream',
  tags: ['Realtime'],
  summary: "Follow a project's events live",
  description:
    `${STREAM_DESCRIPTION}\n\nEvents of the project you may see, as in its activity feed. A ` +
    'project you are not in is 404 `project_not_found`; when you leave it, you get your ' +
    '`member.left`, then `closed` with `access_ended`.',
  security: PUBLIC,
  request: {
    params: z.object({
      projectId: z.uuid().openapi({ param: { name: 'projectId', in: 'path' } }),
    }),
    query: StreamQuerySchema,
  },
  responses: streamResponses,
});

const followMe = createRoute({
  method: 'get',
  path: '/api/v1/realtime/me/stream',
  tags: ['Realtime'],
  summary: 'Follow your own events live',
  description: `${STREAM_DESCRIPTION}\n\nEvents addressed to you by name, in any project.`,
  security: PUBLIC,
  request: { query: StreamQuerySchema },
  responses: streamResponses,
});

function toRealtimeEvent(
  sequence: number,
  event: DomainEvent,
): z.infer<typeof RealtimeEventSchema> {
  return {
    sequence,
    id: event.id,
    type: event.type,
    projectId: event.projectId,
    actorId: event.actorId,
    via: event.via,
    payload: event.payload,
    occurredAt: event.occurredAt.toISOString(),
  };
}

function toSse(message: StreamMessage): SSEMessage {
  switch (message.kind) {
    case 'ready': {
      const ready: z.infer<typeof StreamReadySchema> = {
        stream: message.stream,
        position: message.position,
        reset: message.reset,
        heartbeatMs: message.heartbeatMs,
      };
      return { event: 'ready', id: String(message.position), data: JSON.stringify(ready) };
    }
    case 'event':
      return {
        id: String(message.sequence),
        data: JSON.stringify(toRealtimeEvent(message.sequence, message.event)),
      };
    case 'heartbeat': {
      const heartbeat: z.infer<typeof StreamHeartbeatSchema> = { position: message.position };
      return { event: 'heartbeat', id: String(message.position), data: JSON.stringify(heartbeat) };
    }
    case 'closed': {
      const closed: z.infer<typeof StreamClosedSchema> = {
        position: message.position,
        reason: message.reason,
      };
      return { event: 'closed', id: String(message.position), data: JSON.stringify(closed) };
    }
  }
}

/**
 * Sends the stream's messages until it closes or the client goes away. A failure (the database
 * gone) is logged and ends the response; the client reconnects with a new ticket.
 */
function follow(c: Context<AppEnv>, opened: RealtimeStream): Response {
  c.set('userId', opened.userId);
  // Proxies that buffer responses (nginx) would hold events back.
  c.header('X-Accel-Buffering', 'no');
  const logger = c.get('logger');
  return streamSSE(c, async (stream) => {
    const gone = new AbortController();
    stream.onAbort(() => {
      gone.abort();
    });
    try {
      for await (const message of opened.messages(gone.signal)) {
        await stream.writeSSE(toSse(message));
        if (stream.aborted) gone.abort();
      }
    } catch (error) {
      logger.warn(
        { stream: opened.stream, err: error instanceof Error ? error.message : String(error) },
        'realtime stream failed',
      );
    }
  });
}

export function registerRealtimeRoutes(app: OpenAPIHono<AppEnv>, realtime: RealtimeService): void {
  for (const [name, schema] of [
    ['StreamReady', StreamReadySchema],
    ['RealtimeEvent', RealtimeEventSchema],
    ['StreamHeartbeat', StreamHeartbeatSchema],
    ['StreamClosed', StreamClosedSchema],
  ] as const) {
    app.openAPIRegistry.register(name, schema);
  }

  app.openapi(issueTicket, async (c) => {
    const { ticket, expiresAt } = await realtime.issueTicket(actorOf(c));
    c.header('Cache-Control', 'no-store');
    return c.json({ ticket, expiresAt: expiresAt.toISOString() }, 201);
  });

  const open = (c: Context<AppEnv>, query: z.infer<typeof StreamQuerySchema>, to: StreamTarget) =>
    realtime.open(query.ticket, to, query.lastEventId ?? c.req.header('Last-Event-ID') ?? null);

  app.openapi(followProject, async (c) => {
    const { projectId } = c.req.valid('param');
    const opened = await open(c, c.req.valid('query'), { kind: 'project', projectId });
    return follow(c, opened);
  });

  app.openapi(followMe, async (c) => {
    return follow(c, await open(c, c.req.valid('query'), { kind: 'user' }));
  });
}
