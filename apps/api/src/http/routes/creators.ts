import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import type { MiddlewareHandler } from 'hono';
import type { ProfileService } from '../../services/profiles.js';
import { actorOf } from '../middleware/authentication.js';
import { PageQuerySchema, problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';
import {
  CreatorProfileSchema,
  CreatorSummarySchema,
  toCreatorProfile,
  toCreatorSummary,
} from './profile-schemas.js';

const HandleParamSchema = z.object({
  handle: z
    .string()
    .max(100)
    .openapi({ param: { name: 'handle', in: 'path' }, example: 'ada.l' }),
});

const HandleAvailabilitySchema = z
  .object({
    handle: z
      .string()
      .openapi({ description: 'The handle as it would be stored.', example: 'ada.l' }),
    available: z.boolean(),
    reason: z.enum(['available', 'yours', 'taken', 'invalid', 'reserved']).openapi({
      description: '`yours` is available too: it is already your handle.',
    }),
    detail: z
      .string()
      .nullable()
      .openapi({ description: 'What to tell the creator, if anything.' }),
  })
  .openapi('HandleAvailability');

const HandleLookupSchema = z
  .object({
    handle: z.string().openapi({ example: 'ada.l' }),
    displayName: z.string().openapi({ example: 'Ada Lovelace' }),
  })
  .openapi('HandleLookup', {
    description: 'Who holds a handle: the handle and display name, and nothing else.',
  });

const CreatorSearchQuerySchema = PageQuerySchema.extend({
  query: z
    .string()
    .max(200)
    .openapi({
      description:
        'Text in a handle or name, 2 to 50 characters (a leading @ is dropped). The exact ' +
        'handle comes first, then handles starting with it, then the rest.',
      example: 'ada',
    }),
});

const CreatorPageSchema = z
  .object({ items: z.array(CreatorSummarySchema), nextCursor: z.string().nullable() })
  .openapi('CreatorPage');

/**
 * Other creators' profiles (#12), only of people the signed-in user may see (#89): there is no
 * open directory. Each route counts against a per-user lookup limit, so nobody can walk every
 * handle; the global per-address limit still applies.
 */
export function registerCreatorRoutes(
  app: OpenAPIHono<AppEnv>,
  profiles: ProfileService,
  lookupLimit: MiddlewareHandler<AppEnv>,
): void {
  const handleAvailability = createRoute({
    method: 'get',
    path: '/api/v1/handles/{handle}/availability',
    tags: ['Creators'],
    summary: 'Check a handle',
    description:
      'Whether the signed-in user could take this handle, for checking as they type. Taking it ' +
      'is `PATCH /api/v1/me/profile`, which checks again.',
    middleware: lookupLimit,
    request: { params: HandleParamSchema },
    responses: {
      200: {
        description: 'Whether the handle is free.',
        content: { 'application/json': { schema: HandleAvailabilitySchema } },
      },
      ...problemResponses(400, 401, 429, 502),
    },
  });

  const getCreator = createRoute({
    method: 'get',
    path: '/api/v1/creators/{handle}',
    tags: ['Creators'],
    summary: "Get a creator's profile",
    description:
      'Public fields only, and only of people you may see: yourself, and anyone you share a ' +
      'current project with. Anyone else, a deleted creator and a handle nobody holds are the ' +
      'same 404, so a hidden profile never shows that it exists.',
    middleware: lookupLimit,
    request: { params: HandleParamSchema },
    responses: {
      200: {
        description: 'The creator.',
        content: { 'application/json': { schema: CreatorProfileSchema } },
      },
      ...problemResponses(400, 401, 404, 429, 502),
    },
  });

  const searchCreators = createRoute({
    method: 'get',
    path: '/api/v1/creators',
    tags: ['Creators'],
    summary: 'Search creators',
    description:
      'You and the people you share a current project with, whose handle or name contains the ' +
      'query, with public fields only. Troupe has no open directory, so nobody else is ever ' +
      'found. Creators without a handle, and deleted ones, are never found either.',
    middleware: lookupLimit,
    request: { query: CreatorSearchQuerySchema },
    responses: {
      200: {
        description: 'A page of creators.',
        content: { 'application/json': { schema: CreatorPageSchema } },
      },
      ...problemResponses(400, 401, 422, 429, 502),
    },
  });

  const lookupHandle = createRoute({
    method: 'get',
    path: '/api/v1/handles/{handle}/lookup',
    tags: ['Creators'],
    summary: 'Look up a handle',
    description:
      'Who holds exactly this handle, by handle and display name only, so you can invite ' +
      "someone you already know. Nothing matches partly, and a deleted creator's handle is a " +
      '404, like one nobody holds.',
    middleware: lookupLimit,
    request: { params: HandleParamSchema },
    responses: {
      200: {
        description: 'Who holds the handle.',
        content: { 'application/json': { schema: HandleLookupSchema } },
      },
      ...problemResponses(400, 401, 404, 429, 502),
    },
  });

  app.openapi(handleAvailability, async (c) => {
    const { handle } = c.req.valid('param');
    return c.json(await profiles.handleAvailability(actorOf(c), handle), 200);
  });

  app.openapi(lookupHandle, async (c) => {
    actorOf(c);
    return c.json(await profiles.lookupHandle(c.req.valid('param').handle), 200);
  });

  app.openapi(getCreator, async (c) => {
    const creator = await profiles.creator(actorOf(c), c.req.valid('param').handle);
    return c.json(toCreatorProfile(creator), 200);
  });

  app.openapi(searchCreators, async (c) => {
    const page = await profiles.search(actorOf(c), c.req.valid('query'));
    return c.json({ items: page.items.map(toCreatorSummary), nextCursor: page.nextCursor }, 200);
  });
}
