import type { OpenAPIHono } from '@hono/zod-openapi';
import type { AppEnv } from './types.js';

export const OPENAPI_PATH = '/api/openapi.json';
export const DOCS_PATH = '/api/docs';

/**
 * The document's fixed metadata. No `servers` entry: the committed `openapi.json` must not depend
 * on where the API is deployed, and clients pass their own base URL.
 */
export const openApiConfig = {
  openapi: '3.1.0',
  info: {
    title: 'Troupe API',
    version: '1.0.0',
    description:
      'Backend for Troupe, the collab workspace for creators who bring their own Claude Code. ' +
      'Errors use RFC 9457 problem details (`application/problem+json`).',
  },
} as const;

export function openApiDocument(app: OpenAPIHono<AppEnv>) {
  return app.getOpenAPI31Document(openApiConfig);
}
