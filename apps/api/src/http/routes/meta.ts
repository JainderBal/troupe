import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import { appInfo } from '../../app-info.js';
import { PUBLIC } from '../openapi.js';
import { problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';

const MetaSchema = z
  .object({
    name: z.string().openapi({ example: 'troupe-api' }),
    apiVersion: z.string().openapi({ example: 'v1' }),
  })
  .openapi('Meta');

const getMeta = createRoute({
  method: 'get',
  path: '/api/v1/meta',
  tags: ['Meta'],
  security: PUBLIC,
  summary: 'Describe the API',
  description: 'A public, cheap endpoint the web app can use to check that it reaches the API.',
  responses: {
    200: {
      description: 'API name and version.',
      content: { 'application/json': { schema: MetaSchema } },
    },
    ...problemResponses(429),
  },
});

export function registerMetaRoutes(app: OpenAPIHono<AppEnv>): void {
  app.openapi(getMeta, (c) => c.json({ name: appInfo.name, apiVersion: appInfo.apiVersion }, 200));
}
