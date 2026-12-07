import { verifyWebhook } from '@clerk/backend/webhooks';
import { z } from 'zod';
import type {
  IdentityEvent,
  IdentityWebhooks,
  RequestHeaders,
  WebhookReceipt,
} from '../ports/identity.js';
import { ClerkUserSchema, profileOf } from './clerk-identity.js';

const SVIX_HEADERS = ['svix-id', 'svix-timestamp', 'svix-signature'] as const;

const ClerkEventSchema = z.object({ type: z.string().min(1), data: z.unknown() });
const DeletedUserSchema = z.object({ id: z.string().min(1) });

/**
 * Clerk's webhooks, delivered by Svix. The signature (HMAC-SHA256 with the endpoint's signing
 * secret over the delivery id, the timestamp and the exact body) and the timestamp (at most five
 * minutes off) are checked by Clerk's SDK before the body is parsed.
 */
export class ClerkWebhookReceiver implements IdentityWebhooks {
  readonly provider = 'clerk';
  readonly #signingSecret: string;

  constructor(options: { readonly signingSecret: string }) {
    this.#signingSecret = options.signingSecret;
  }

  async receive(headers: RequestHeaders, body: string): Promise<WebhookReceipt> {
    const signed = new Headers();
    for (const name of SVIX_HEADERS) {
      const value = headers.get(name);
      if (value !== null) signed.set(name, value);
    }
    let payload: unknown;
    try {
      payload = await verifyWebhook(
        new Request('https://troupe.invalid/api/webhooks/clerk', {
          method: 'POST',
          headers: signed,
          body,
        }),
        { signingSecret: this.#signingSecret },
      );
    } catch {
      return { ok: false, reason: 'signature' };
    }
    const deliveryId = signed.get('svix-id');
    const event = eventOf(payload);
    if (deliveryId === null || event === null) return { ok: false, reason: 'payload' };
    return { ok: true, deliveryId, event };
  }
}

/** The event in a verified payload, or null when its shape is not Clerk's. */
function eventOf(payload: unknown): IdentityEvent | null {
  const parsed = ClerkEventSchema.safeParse(payload);
  if (!parsed.success) return null;
  const { type, data } = parsed.data;
  if (type === 'user.created' || type === 'user.updated') {
    const user = ClerkUserSchema.safeParse(data);
    if (!user.success) return null;
    const profile = profileOf(user.data);
    const { updatedAt } = profile;
    return updatedAt === null ? null : { type: 'user.changed', profile: { ...profile, updatedAt } };
  }
  if (type === 'user.deleted') {
    const user = DeletedUserSchema.safeParse(data);
    return user.success ? { type: 'user.deleted', externalUserId: user.data.id } : null;
  }
  return { type: 'other', name: type };
}
