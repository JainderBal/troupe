import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import type { OwnProfile, ProfileService } from '../../services/profiles.js';
import { actorOf } from '../middleware/authentication.js';
import { problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';
import {
  ETagHeaderSchema,
  IfMatchHeaderSchema,
  setETag,
  versionFromIfMatch,
} from '../versioning.js';
import { SocialLinkSchema, toSocialLinks } from './profile-schemas.js';

const MeSchema = z
  .object({
    id: z.uuid(),
    email: z.string().nullable().openapi({ example: 'ada@example.com' }),
    emailVerified: z.boolean().openapi({
      description: 'Only a verified address can accept an email invitation.',
    }),
    displayName: z.string().openapi({ example: 'Ada Lovelace' }),
    handle: z.string().nullable().openapi({
      description: 'Chosen on the profile page; other creators find and invite you by it.',
      example: 'ada.l',
    }),
    avatarUrl: z.string().nullable(),
    bio: z.string().nullable(),
    niches: z.array(z.string()).openapi({ example: ['math', 'short films'] }),
    socialLinks: z.array(SocialLinkSchema),
    timezone: z.string().openapi({ example: 'Europe/London' }),
    createdAt: z.iso.datetime(),
    version: z.number().int().openapi({
      description: 'Also sent as the ETag: send it back in If-Match to change the profile.',
      example: 1,
    }),
  })
  .openapi('Me');

const ProfileChangesSchema = z
  .strictObject({
    displayName: z.string().optional().openapi({
      description: 'Up to 80 characters. Once set here, the name stops following the one in Clerk.',
      example: 'Ada L.',
    }),
    handle: z
      .string()
      .optional()
      .openapi({
        description:
          '3 to 30 letters, digits, underscores and dots, starting with a letter or digit. ' +
          'Stored in lowercase; a leading @ is dropped. The old handle is released.',
        example: 'ada.l',
      }),
    bio: z.string().nullable().optional().openapi({
      description: 'Up to 500 characters; null removes it.',
    }),
    niches: z
      .array(z.string())
      .optional()
      .openapi({
        description: 'Up to 10 tags of 2 to 30 characters, stored in lowercase without repeats.',
        example: ['math', 'short films'],
      }),
    timezone: z.string().optional().openapi({
      description: 'An IANA time zone name. Due dates and briefs are shown in it.',
      example: 'Europe/London',
    }),
    avatar: z
      .object({
        character: z.string().openapi({ example: 'editor' }),
        tone: z.number().int().openapi({ example: 2 }),
        version: z.enum(['f', 'm']),
      })
      .nullable()
      .optional()
      .openapi({
        description:
          'The drawn avatar: one of the characters, a skin tone from 0 to 4, and the female (f) or ' +
          'male (m) version; null goes back to Troupe’s logo. It is returned as `avatarUrl`, ' +
          '`troupe:avatar/<character>/<tone>/<version>`, wherever the person shows.',
      }),
  })
  .refine((changes) => Object.keys(changes).length > 0, {
    message: 'Send at least one field to change.',
  })
  .openapi('ProfileChanges', { description: 'Fields left out stay as they are.' });

const SocialLinksSchema = z
  .strictObject({
    links: z.array(SocialLinkSchema).openapi({
      description: 'Every link, in the order they show (at most 10). An empty list removes them.',
    }),
  })
  .openapi('SocialLinks');

const meResponse = {
  description: 'The signed-in user.',
  headers: ETagHeaderSchema,
  content: { 'application/json': { schema: MeSchema } },
};

const getMe = createRoute({
  method: 'get',
  path: '/api/v1/me',
  tags: ['Account'],
  summary: 'Get the signed-in user',
  description:
    "Troupe's record of the signed-in user: the account and the profile. It is created from the " +
    "Clerk profile on the user's first request, so the web app can call this right after sign-in.",
  responses: { 200: meResponse, ...problemResponses(401, 429, 502) },
});

const updateProfile = createRoute({
  method: 'patch',
  path: '/api/v1/me/profile',
  tags: ['Account'],
  summary: 'Change the profile',
  description:
    "Changes the given fields of the signed-in user's profile. Every rule broken is reported at " +
    'once (422 `profile_invalid`, with a code per field); a handle someone else holds is a 409 ' +
    '`handle_taken`.',
  request: {
    headers: IfMatchHeaderSchema,
    body: { required: true, content: { 'application/json': { schema: ProfileChangesSchema } } },
  },
  responses: { 200: meResponse, ...problemResponses(400, 401, 409, 412, 422, 429, 502) },
});

const replaceSocialLinks = createRoute({
  method: 'put',
  path: '/api/v1/me/social-links',
  tags: ['Account'],
  summary: 'Replace the profile links',
  description:
    'Replaces every link on the profile. A link must be https and, except for `website`, on ' +
    "the platform's own site (422 `social_links_invalid`, with errors at `links.<index>.url`).",
  request: {
    headers: IfMatchHeaderSchema,
    body: { required: true, content: { 'application/json': { schema: SocialLinksSchema } } },
  },
  responses: { 200: meResponse, ...problemResponses(400, 401, 412, 422, 429, 502) },
});

function toMe({ user, socialLinks }: OwnProfile): z.infer<typeof MeSchema> {
  return {
    id: user.id,
    email: user.email,
    emailVerified: user.emailVerified,
    displayName: user.displayName,
    handle: user.handle,
    avatarUrl: user.avatarUrl,
    bio: user.bio,
    niches: [...user.niches],
    socialLinks: toSocialLinks(socialLinks),
    timezone: user.timezone,
    createdAt: user.createdAt.toISOString(),
    version: user.version,
  };
}

export function registerMeRoutes(app: OpenAPIHono<AppEnv>, profiles: ProfileService): void {
  app.openapi(getMe, async (c) => {
    const profile = await profiles.me(actorOf(c));
    setETag(c, profile.user.version);
    return c.json(toMe(profile), 200);
  });

  app.openapi(updateProfile, async (c) => {
    const version = versionFromIfMatch(c.req.valid('header')['if-match']);
    const profile = await profiles.updateProfile(actorOf(c), version, c.req.valid('json'));
    setETag(c, profile.user.version);
    return c.json(toMe(profile), 200);
  });

  app.openapi(replaceSocialLinks, async (c) => {
    const version = versionFromIfMatch(c.req.valid('header')['if-match']);
    const { links } = c.req.valid('json');
    const profile = await profiles.replaceSocialLinks(actorOf(c), version, links);
    setETag(c, profile.user.version);
    return c.json(toMe(profile), 200);
  });
}
