import { createTroupeClient, devUserMiddleware, type TroupeClient } from '@troupe/client';
import type { DevUsers } from './dev-users';

type Fetch = typeof globalThis.fetch;

/** With development sign-in: each request goes as this tab's person, read when it's sent. */
export function devClient(
  apiUrl: string,
  users: Pick<DevUsers, 'current'>,
  fetch?: Fetch,
): TroupeClient {
  const client = createTroupeClient({ baseUrl: apiUrl, ...(fetch ? { fetch } : {}) });
  client.use(devUserMiddleware(users.current));
  return client;
}

/**
 * With Clerk: each request carries the session's token as a Bearer token, fresh from Clerk, since
 * cookies don't cross from the web app's host to the API's. Signed out, it carries nothing.
 */
export function clerkClient(
  apiUrl: string,
  getToken: () => Promise<string | null> | null,
  fetch?: Fetch,
): TroupeClient {
  return createTroupeClient({ baseUrl: apiUrl, getToken, ...(fetch ? { fetch } : {}) });
}
