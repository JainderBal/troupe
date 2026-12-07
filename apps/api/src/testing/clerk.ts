import { createHmac, randomBytes, randomUUID } from 'node:crypto';

/** A Clerk user's `updated_at` in tests: 2026-01-01T00:00:00Z. */
export const CLERK_UPDATED_AT = 1_767_225_600_000;

/** A user as Clerk's Backend API and webhooks send it, trimmed to the fields Troupe reads and a few more. */
export function clerkUser(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    object: 'user',
    first_name: 'Ada',
    last_name: 'Lovelace',
    username: 'ada',
    has_image: true,
    image_url: 'https://img.clerk.test/ada.png',
    primary_email_address_id: 'idn_primary',
    email_addresses: [
      {
        id: 'idn_other',
        object: 'email_address',
        email_address: 'ada@other.example.com',
        verification: { status: 'verified', strategy: 'email_code' },
      },
      {
        id: 'idn_primary',
        object: 'email_address',
        email_address: 'ada@example.com',
        verification: { status: 'verified', strategy: 'email_code' },
      },
    ],
    created_at: CLERK_UPDATED_AT,
    updated_at: CLERK_UPDATED_AT,
    ...overrides,
  };
}

/** A Clerk webhook event: `user.created`, `user.updated`, `user.deleted` or anything else. */
export function clerkEvent(type: string, data: unknown) {
  return {
    type,
    object: 'event',
    data,
    instance_id: 'ins_test',
    timestamp: CLERK_UPDATED_AT,
    // Clerk sends the request that caused the event; Troupe must never log or keep it.
    event_attributes: { http_request: { client_ip: '203.0.113.9', user_agent: 'test' } },
  };
}

/** A webhook signing secret made for this test run, in Clerk's `whsec_<base64>` form. */
export function webhookSecret(): string {
  return `whsec_${randomBytes(24).toString('base64')}`;
}

export interface SignedWebhook {
  readonly headers: Record<string, string>;
  readonly body: string;
}

/**
 * Signs `payload` the way Svix does for Clerk: HMAC-SHA256 over `<id>.<timestamp>.<body>` with
 * the secret's key, sent as `svix-signature: v1,<base64>`.
 */
export function signedWebhook(
  secret: string,
  payload: unknown,
  options: { readonly id?: string; readonly at?: Date; readonly body?: string } = {},
): SignedWebhook {
  const body = options.body ?? JSON.stringify(payload);
  const id = options.id ?? `msg_${randomUUID()}`;
  const timestamp = Math.floor((options.at ?? new Date()).getTime() / 1000);
  const key = Buffer.from(secret.slice('whsec_'.length), 'base64');
  const signature = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64');
  return {
    body,
    headers: {
      'content-type': 'application/json',
      'svix-id': id,
      'svix-timestamp': String(timestamp),
      'svix-signature': `v1,${signature}`,
    },
  };
}
