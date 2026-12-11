import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import { appInfo } from '../../app-info.js';
import { PUBLIC } from '../openapi.js';
import { problemResponses } from '../schemas.js';
import type { AppEnv, SignIn } from '../types.js';

const SignInSchema = z
  .discriminatedUnion('mode', [
    z.object({ mode: z.literal('dev') }),
    z.object({
      mode: z.literal('clerk'),
      publishableKey: z.string().openapi({ example: 'pk_test_aaaaaaaaaaaaaaaaaaaaaa' }),
    }),
  ])
  .openapi('SignIn', {
    description:
      'How people sign in (#155). `dev`: development sign-in, never in production, where the ' +
      'header `X-Dev-User: <name>` signs a request in as that development user. `clerk`: with ' +
      "Clerk, whose sessions the API verifies; `publishableKey` is the Clerk instance's " +
      'publishable key, public by design, for the web app to start Clerk with.',
  });

const MetaSchema = z
  .object({
    name: z.string().openapi({ example: 'troupe-api' }),
    apiVersion: z.string().openapi({ example: 'v1' }),
    signIn: SignInSchema,
  })
  .openapi('Meta');

const getMeta = createRoute({
  method: 'get',
  path: '/api/v1/meta',
  tags: ['Meta'],
  security: PUBLIC,
  summary: 'Describe the API',
  description:
    'A public, cheap endpoint the web app can use to check that it reaches the API, and to learn ' +
    'how people sign in to it.',
  responses: {
    200: {
      description: 'API name and version, and how people sign in.',
      content: { 'application/json': { schema: MetaSchema } },
    },
    ...problemResponses(429),
  },
});

export function registerMetaRoutes(app: OpenAPIHono<AppEnv>, signIn: SignIn): void {
  app.openapi(getMeta, (c) =>
    c.json({ name: appInfo.name, apiVersion: appInfo.apiVersion, signIn }, 200),
  );
}
