import { createRoute, type OpenAPIHono } from '@hono/zod-openapi';
import type { Context } from 'hono';
import type { PaymentEndpoint } from '../../ports/payments.js';
import type { StripeEventService } from '../../services/stripe-events.js';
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

const STRIPE_WEBHOOK_RULES =
  "Stripe's signature over the exact body is checked first, with five minutes' tolerance, and " +
  'live-mode events are refused: Troupe runs in Stripe test mode only. A new event is stored ' +
  'with the job that handles it, and the answer comes before any handling. A repeat delivery ' +
  'changes nothing. Not for the web app.';

const STRIPE_WEBHOOK_RESPONSES = {
  204: { description: 'Stored, or stored already.' },
  ...problemResponses(400, 413, 429),
};

const receiveStripeWebhook = createRoute({
  method: 'post',
  path: '/api/webhooks/stripe',
  tags: ['Webhooks'],
  security: PUBLIC,
  summary: 'Receive a Stripe webhook',
  description: `Stripe calls this with events on Troupe's own account (#36). ${STRIPE_WEBHOOK_RULES}`,
  responses: STRIPE_WEBHOOK_RESPONSES,
});

const receiveStripeConnectWebhook = createRoute({
  method: 'post',
  path: '/api/webhooks/stripe/connect',
  tags: ['Webhooks'],
  security: PUBLIC,
  summary: "Receive a Stripe webhook about members' accounts",
  description:
    "Stripe calls this with events on members' connected accounts (#36), signed with the " +
    `Connect endpoint's own secret. ${STRIPE_WEBHOOK_RULES}`,
  responses: STRIPE_WEBHOOK_RESPONSES,
});

export function registerWebhookRoutes(
  app: OpenAPIHono<AppEnv>,
  userSync: UserSyncService,
  stripeEvents: StripeEventService,
): void {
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

  /** Both Stripe endpoints take a delivery the same way; only their secrets differ. */
  async function receiveStripe(c: Context<AppEnv>, endpoint: PaymentEndpoint) {
    // The raw text: the signature covers these exact bytes, so nothing may parse them first.
    const body = await c.req.text();
    const outcome = await stripeEvents.receive(endpoint, c.req.raw.headers, body);
    switch (outcome) {
      case 'refused':
        return badRequest(
          c,
          'webhook_signature_invalid',
          'The webhook signature is missing, does not match, or is too old.',
        );
      case 'invalid':
        return badRequest(
          c,
          'webhook_payload_invalid',
          'The webhook is signed but is not a Stripe event this endpoint takes.',
        );
      case 'livemode':
        return badRequest(
          c,
          'webhook_livemode_refused',
          'The event is from live mode, and Troupe runs in Stripe test mode only.',
        );
      case 'stored':
      case 'duplicate':
        return c.body(null, 204);
    }
  }

  app.openapi(receiveStripeWebhook, (c) => receiveStripe(c, 'platform'));
  app.openapi(receiveStripeConnectWebhook, (c) => receiveStripe(c, 'connect'));
}
