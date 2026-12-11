/**
 * Typed client for the Troupe API.
 *
 * The types in `schema.d.ts` are generated from `apps/api/openapi.json` (run `node --run gen` in
 * apps/api). Every path, parameter, body and response is checked by TypeScript.
 *
 * @example
 * const api = createTroupeClient({
 *   baseUrl: import.meta.env.VITE_API_URL,
 *   getToken: () => clerk.session?.getToken() ?? null,
 * });
 * const { data, error } = await api.GET('/api/v1/meta');
 */
import createClient, { type Client, type Middleware } from 'openapi-fetch';
import type { components, paths } from './schema.js';

export type { components, paths };

/** RFC 9457 problem details returned by every failing request. */
export type Problem = components['schemas']['Problem'];

export interface TroupeClientOptions {
  /** The API origin, for example `https://api.example.com`. */
  readonly baseUrl: string;
  /**
   * Returns the current Clerk session token, or null when signed out. It is sent as a Bearer token
   * because cookies do not cross between the web app's host and the API's host.
   */
  readonly getToken?: () => Promise<string | null | undefined> | string | null | undefined;
  /** Custom fetch, for tests or server-side rendering. */
  readonly fetch?: typeof globalThis.fetch;
}

export type TroupeClient = Client<paths>;

export function bearerTokenMiddleware(
  getToken: NonNullable<TroupeClientOptions['getToken']>,
): Middleware {
  return {
    async onRequest({ request }) {
      const token = await getToken();
      if (token) request.headers.set('Authorization', `Bearer ${token}`);
      return request;
    },
  };
}

/**
 * The header development sign-in reads: the name of a development user, such as `ada`. The API
 * honours it only with `AUTH_MODE=dev`, never in production; `GET /api/v1/meta` says which.
 */
export const DEV_USER_HEADER = 'X-Dev-User';

/** Signs each request in as the development user `getName` returns, while it returns one. */
export function devUserMiddleware(getName: () => string | null | undefined): Middleware {
  return {
    onRequest({ request }) {
      const name = getName();
      if (name) request.headers.set(DEV_USER_HEADER, name);
      return request;
    },
  };
}

export function createTroupeClient(options: TroupeClientOptions): TroupeClient {
  const client = createClient<paths>({
    baseUrl: options.baseUrl,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  if (options.getToken) client.use(bearerTokenMiddleware(options.getToken));
  return client;
}
