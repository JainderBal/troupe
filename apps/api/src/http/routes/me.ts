import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import type { User } from '../../domain/users.js';
import type { IdentityService } from '../../services/identity.js';
import { actorOf } from '../middleware/authentication.js';
import { problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';
import { ETagHeaderSchema, setETag } from '../versioning.js';

const MeSchema = z
  .object({
    id: z.uuid(),
    email: z.string().nullable().openapi({ example: 'ada@example.com' }),
    emailVerified: z.boolean().openapi({
      description: 'Only a verified address can accept an email invitation.',
    }),
    displayName: z.string().openapi({ example: 'Ada Lovelace' }),
    handle: z.string().nullable().openapi({ description: 'Chosen on the profile page.' }),
    avatarUrl: z.string().nullable(),
    timezone: z.string().openapi({ example: 'Europe/London' }),
    createdAt: z.iso.datetime(),
  })
  .openapi('Me');

const getMe = createRoute({
  method: 'get',
  path: '/api/v1/me',
  tags: ['Account'],
  summary: 'Get the signed-in user',
  description:
    "Troupe's record of the signed-in user. It is created from the Clerk profile on the user's " +
    'first request, so the web app can call this right after sign-in.',
  responses: {
    200: {
      description: 'The signed-in user.',
      headers: ETagHeaderSchema,
      content: { 'application/json': { schema: MeSchema } },
    },
    ...problemResponses(401, 429, 502),
  },
});

function toMe(user: User): z.infer<typeof MeSchema> {
  return {
    id: user.id,
    email: user.email,
    emailVerified: user.emailVerified,
    displayName: user.displayName,
    handle: user.handle,
    avatarUrl: user.avatarUrl,
    timezone: user.timezone,
    createdAt: user.createdAt.toISOString(),
  };
}

export function registerMeRoutes(app: OpenAPIHono<AppEnv>, identity: IdentityService): void {
  app.openapi(getMe, async (c) => {
    const user = await identity.me(actorOf(c));
    setETag(c, user.version);
    return c.json(toMe(user), 200);
  });
}
