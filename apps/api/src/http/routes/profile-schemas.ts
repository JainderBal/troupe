import { z } from '@hono/zod-openapi';
import type { CreatorProfile, CreatorSummary, SocialLink } from '../../domain/profiles.js';
import { SOCIAL_PLATFORMS } from '../../domain/profiles.js';

/** Profile shapes shared by the signed-in user's routes and other creators' routes (#12). */

export const SocialLinkSchema = z
  .object({
    platform: z.enum(SOCIAL_PLATFORMS).openapi({ example: 'instagram' }),
    url: z.string().openapi({ example: 'https://instagram.com/ada' }),
  })
  .openapi('SocialLink', {
    description:
      "An https link on the platform's own site (any site for `website`), at most 500 characters.",
  });

export const CreatorSummarySchema = z
  .object({
    id: z.uuid(),
    handle: z.string().openapi({ example: 'ada.l' }),
    displayName: z.string().openapi({ example: 'Ada Lovelace' }),
    avatarUrl: z.string().nullable(),
    niches: z.array(z.string()).openapi({ example: ['math', 'short films'] }),
  })
  .openapi('CreatorSummary', { description: 'A creator in search results: public fields only.' });

export const CreatorProfileSchema = CreatorSummarySchema.extend({
  bio: z.string().nullable(),
  socialLinks: z.array(SocialLinkSchema),
  timezone: z.string().openapi({ example: 'Europe/London' }),
}).openapi('CreatorProfile', {
  description: 'A creator as other creators see them: never the email or account details.',
});

export function toSocialLinks(links: readonly SocialLink[]): z.infer<typeof SocialLinkSchema>[] {
  return links.map((link) => ({ platform: link.platform, url: link.url }));
}

export function toCreatorSummary(creator: CreatorSummary): z.infer<typeof CreatorSummarySchema> {
  return {
    id: creator.id,
    handle: creator.handle,
    displayName: creator.displayName,
    avatarUrl: creator.avatarUrl,
    niches: [...creator.niches],
  };
}

export function toCreatorProfile(creator: CreatorProfile): z.infer<typeof CreatorProfileSchema> {
  return {
    ...toCreatorSummary(creator),
    bio: creator.bio,
    socialLinks: toSocialLinks(creator.socialLinks),
    timezone: creator.timezone,
  };
}
