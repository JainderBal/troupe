import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import { EVENT_CHANNELS } from '../../domain/events.js';
import { SECURITY_EVENT_TYPES } from '../../domain/security-events.js';
import type { SecurityEventService, SecurityEventView } from '../../services/security-events.js';
import { actorOf } from '../middleware/authentication.js';
import { PageQuerySchema, problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';
import { PersonSchema, toPerson } from './invitations.js';

const SecurityEventSchema = z
  .object({
    id: z.uuid().openapi({ description: 'The id of the event it records.' }),
    type: z.enum(SECURITY_EVENT_TYPES).openapi({
      description:
        'What happened: an agent token made, first used or revoked; your payout account made or ' +
        'changed; a payout, a cost or cancelling a project approved by you; your role changed; ' +
        'an export of your data asked for.',
      example: 'agent_token.first_used',
    }),
    projectId: z.uuid().nullable().openapi({
      description:
        'The project it happened in; null for your tokens, your payout account and your exports.',
    }),
    actor: PersonSchema.nullable().openapi({
      description:
        'Who did it. A deleted account shows as "Deleted user"; null only if the account is gone.',
    }),
    via: z.enum(EVENT_CHANNELS).openapi({
      description:
        "How: `web` in the app, `claude_code` through someone's own Claude Code, or `system` " +
        'when Troupe did it (Stripe reporting a change, a token revoked because you left).',
    }),
    details: z.record(z.string(), z.unknown()).openapi({
      description:
        "The event's facts, by type: a token's id, shown prefix and scope; an account's status; " +
        "the payout, cost or request approved; the role before and after; an export's id. " +
        'Never secrets.',
    }),
    occurredAt: z.iso.datetime(),
  })
  .openapi('SecurityEvent', {
    description: 'One entry of your security log: something to recognize, or to act on if not.',
  });

const SecurityEventPageSchema = z
  .object({ items: z.array(SecurityEventSchema), nextCursor: z.string().nullable() })
  .openapi('SecurityEventPage');

function toSecurityEvent({ event, actor }: SecurityEventView): z.infer<typeof SecurityEventSchema> {
  return {
    id: event.id,
    type: event.type,
    projectId: event.projectId,
    actor: toPerson(actor),
    via: event.via,
    details: event.details,
    occurredAt: event.occurredAt.toISOString(),
  };
}

/** The signed-in person's own security log (#57). */
export function registerSecurityEventRoutes(
  app: OpenAPIHono<AppEnv>,
  securityEvents: SecurityEventService,
): void {
  const listSecurityEvents = createRoute({
    method: 'get',
    path: '/api/v1/me/security-events',
    tags: ['Account'],
    summary: 'List your security events',
    description:
      'What happened to your keys, money and data, newest first: your agent tokens made, first ' +
      'used and revoked, your payout account made and changed, the payouts, costs and ' +
      'cancellations you approved, changes to your role in a project, and exports of your data. ' +
      'Anything you did not do is worth acting on: revoke the token, or tell the project.',
    request: { query: PageQuerySchema },
    responses: {
      200: {
        description: 'A page of your security log.',
        content: { 'application/json': { schema: SecurityEventPageSchema } },
      },
      ...problemResponses(400, 401, 422, 429, 502),
    },
  });

  app.openapi(listSecurityEvents, async (c) => {
    const page = await securityEvents.list(actorOf(c), c.req.valid('query'));
    return c.json({ items: page.items.map(toSecurityEvent), nextCursor: page.nextCursor }, 200);
  });
}
