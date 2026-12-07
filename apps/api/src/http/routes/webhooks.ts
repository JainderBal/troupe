import { createRoute, type OpenAPIHono } from '@hono/zod-openapi';
import type { UserSyncService } from '../../services/user-sync.js';
import { badRequest } from '../errors.js';
import { PUBLIC } from '../openapi.js';
import { problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';

const receiveClerkWebhook = createRoute({
  method: 'post',
  path: '/api/webhooks/clerk',
  tags: ['Webhooks'],
  security: PUBLIC,
  summary: 'Receive a Clerk webhook',
  description:
    'Clerk calls this, through Svix, when a user is created, updated or deleted. The Svix ' +
    'signature over the exact body is checked before the body is read. Each delivery is handled ' +
    "once, and changes apply in the order of Clerk's `updated_at`. Not for the web app.",
  responses: {
    204: { description: 'Handled: applied, a repeat, or an event Troupe does not use.' },
    ...problemResponses(400, 413, 429),
  },
});

export function registerWebhookRoutes(app: OpenAPIHono<AppEnv>, userSync: UserSyncService): void {
  app.openapi(receiveClerkWebhook, async (c) => {
    // The raw text: the signature covers these exact bytes, so nothing may parse them first.
    const body = await c.req.text();
    const outcome = await userSync.receiveWebhook(c.req.raw.headers, body);
    if (outcome === 'refused') {
      return badRequest(
        c,
        'webhook_signature_invalid',
        'The webhook signature is missing, does not match, or is too old.',
      );
    }
    if (outcome === 'invalid') {
      return badRequest(c, 'webhook_payload_invalid', 'The webhook is signed but cannot be read.');
    }
    return c.body(null, 204);
  });
}
