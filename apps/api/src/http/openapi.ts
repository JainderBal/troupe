import type { OpenAPIHono } from '@hono/zod-openapi';
import type { AppEnv } from './types.js';

export const OPENAPI_PATH = '/api/openapi.json';
export const DOCS_PATH = '/api/docs';

/** The security scheme every operation requires unless it declares `security: []`. */
export const BEARER_AUTH = 'bearerAuth';

type OpenAPIObjectConfig = Parameters<OpenAPIHono<AppEnv>['getOpenAPI31Document']>[0];

export const bearerAuthScheme = {
  type: 'http',
  scheme: 'bearer',
  bearerFormat: 'JWT',
  description:
    "The Clerk session token from the web app's `getToken()`, sent as `Authorization: Bearer`.",
} as const;

/** For routes anyone may call: `security: PUBLIC`. */
export const PUBLIC: Record<string, string[]>[] = [];

/**
 * The document's fixed metadata. No `servers` entry: the committed `openapi.json` must not depend
 * on where the API is deployed, and clients pass their own base URL.
 */
export const openApiConfig: OpenAPIObjectConfig = {
  openapi: '3.1.0',
  info: {
    title: 'Troupe API',
    version: '1.0.0',
    description:
      'Backend for Troupe, the collab workspace for creators who bring their own Claude Code. ' +
      'Errors use RFC 9457 problem details (`application/problem+json`). Every operation needs ' +
      'a signed-in user unless it says otherwise.',
  },
  security: [{ [BEARER_AUTH]: [] }],
};

export function openApiDocument(app: OpenAPIHono<AppEnv>) {
  return app.getOpenAPI31Document(openApiConfig);
}
