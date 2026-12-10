import Stripe from 'stripe';
import { z } from 'zod';
import type { RequestHeaders } from '../ports/identity.js';
import type {
  PaymentEndpoint,
  PaymentEvent,
  PaymentWebhookReceipt,
  PaymentWebhooks,
  Payments,
} from '../ports/payments.js';

/**
 * The API version Troupe is written against: the one this version of the SDK pins. Upgrading the
 * SDK fails the type check here until the code is checked against the new version.
 */
export const STRIPE_API_VERSION = '2026-11-18.endive';

/** How old a signature may be when it arrives, as Stripe advises: five minutes. */
export const STRIPE_SIGNATURE_TOLERANCE_SECONDS = 300;

/** The header Stripe signs each delivery in. */
export const STRIPE_SIGNATURE_HEADER = 'Stripe-Signature';

/** The fields of an event Troupe reads. The rest is kept as it came, for handlers. */
const stripeEventSchema = z.looseObject({
  id: z
    .string()
    .max(255)
    .regex(/^evt_[A-Za-z0-9_]+$/),
  object: z.literal('event'),
  type: z
    .string()
    .max(255)
    .regex(/^[a-z0-9_]+(?:\.[a-z0-9_]+)+$/),
  account: z
    .string()
    .max(255)
    .regex(/^acct_[A-Za-z0-9]+$/)
    .optional(),
  livemode: z.boolean(),
  created: z.int().positive(),
  data: z.looseObject({ object: z.looseObject({}) }),
});

/** Reads a Stripe event, from a webhook or the API; null when it isn't one Troupe can read. */
export function readStripeEvent(value: unknown): PaymentEvent | null {
  const parsed = stripeEventSchema.safeParse(value);
  if (!parsed.success) return null;
  const event = parsed.data;
  return {
    id: event.id,
    type: event.type,
    account: event.account ?? null,
    livemode: event.livemode,
    createdAt: new Date(event.created * 1_000),
    payload: event,
  };
}

/** The `whsec_…` signing secret of each endpoint; null where none is set. */
export interface StripeWebhookSecrets {
  readonly platform: string | null;
  readonly connect: string | null;
}

/**
 * Stripe's webhooks, checked with the official SDK. Checking needs only the endpoints' signing
 * secrets, never the API key, and an endpoint without one refuses every delivery.
 */
export class StripeWebhookReceiver implements PaymentWebhooks {
  readonly provider = 'stripe';
  readonly #secrets: StripeWebhookSecrets;

  constructor(secrets: StripeWebhookSecrets) {
    this.#secrets = secrets;
  }

  async receive(
    endpoint: PaymentEndpoint,
    headers: RequestHeaders,
    body: string,
    receivedAt: Date,
  ): Promise<PaymentWebhookReceipt> {
    const secret = this.#secrets[endpoint];
    if (secret === null) return { ok: false, reason: 'unconfigured' };
    const signature = headers.get(STRIPE_SIGNATURE_HEADER);
    if (signature === null) return { ok: false, reason: 'signature' };

    let parsed: unknown;
    try {
      parsed = await Stripe.webhooks.constructEventAsync(
        body,
        signature,
        secret,
        STRIPE_SIGNATURE_TOLERANCE_SECONDS,
        undefined,
        receivedAt.getTime(),
      );
    } catch (error) {
      // Only the reason is kept: the SDK's message can quote the end of the secret.
      const reason =
        error instanceof Stripe.errors.StripeSignatureVerificationError ? 'signature' : 'payload';
      return { ok: false, reason };
    }
    const event = readStripeEvent(parsed);
    // A connected account's event names its account, and the platform's never does.
    if (event === null || (event.account !== null) !== (endpoint === 'connect')) {
      return { ok: false, reason: 'payload' };
    }
    return { ok: true, event };
  }
}

/** Where API calls go instead of api.stripe.com: stripe-mock, in tests. */
export interface StripeApiAddress {
  readonly host: string;
  readonly port: number;
  readonly protocol: 'http' | 'https';
}

export interface StripePaymentsOptions {
  /** A test-mode secret key, `sk_test_…`: configuration refuses any other. */
  readonly secretKey: string;
  readonly address?: StripeApiAddress;
  /** Replaces the SDK's HTTP client, in tests. */
  readonly httpClient?: Stripe.HttpClient;
}

/**
 * Calls to Stripe with the official SDK, at the pinned API version. The SDK retries a failed
 * call twice, with the same idempotency key, and gives up on one after 20 seconds. It sends Stripe
 * no telemetry about Troupe's requests.
 */
export class StripePayments implements Payments {
  readonly provider = 'stripe';
  readonly #stripe: Stripe;

  constructor({ secretKey, address, httpClient }: StripePaymentsOptions) {
    this.#stripe = new Stripe(secretKey, {
      apiVersion: STRIPE_API_VERSION,
      maxNetworkRetries: 2,
      timeout: 20_000,
      telemetry: false,
      appInfo: { name: 'Troupe' },
      ...address,
      ...(httpClient === undefined ? {} : { httpClient }),
    });
  }

  async retrieveEvent(eventId: string, account: string | null): Promise<PaymentEvent | null> {
    let retrieved: unknown;
    try {
      retrieved = await this.#stripe.events.retrieve(
        eventId,
        {},
        account === null ? {} : { stripeAccount: account },
      );
    } catch (error) {
      if (
        error instanceof Stripe.errors.StripeInvalidRequestError &&
        error.code === 'resource_missing'
      ) {
        return null;
      }
      throw error;
    }
    const event = readStripeEvent(retrieved);
    if (event === null) {
      throw new Error(`Stripe answered with event ${eventId} in a shape Troupe cannot read.`);
    }
    return event;
  }
}
