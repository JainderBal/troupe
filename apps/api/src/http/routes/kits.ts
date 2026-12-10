import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import {
  type KitTemplate,
  MAX_AUTO_DM_KEYWORD_LENGTH,
  MAX_KIT_TEXT_LENGTH,
  MAX_RELEASE_POST_URL_LENGTH,
} from '../../domain/kits.js';
import { PAGE_STATUSES } from '../../domain/projects.js';
import { ACTOR_CHANNELS } from '../../domain/users.js';
import type { KitService, KitView, ReleaseBoard } from '../../services/kits.js';
import { actorOf } from '../middleware/authentication.js';
import { problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';
import {
  ETagHeaderSchema,
  IfMatchHeaderSchema,
  setETag,
  versionFromIfMatch,
} from '../versioning.js';
import { PersonSchema, toPerson } from './invitations.js';
import { IsoDate } from './terms.js';

const LINK =
  '`{link}` marks where the member’s own link goes: the page’s link with their referral code.';

const KitTemplateSchema = z
  .object({
    autoDmKeyword: z.string().nullable().openapi({
      description: 'The one word people comment or send to get the DM; null for none.',
      example: 'NIGHT',
    }),
    dmText: z.string().openapi({ description: `The DM text. ${LINK}` }),
    pitchCaption: z.string().openapi({ description: `The pitch post's caption. ${LINK}` }),
    releaseCaption: z.string().openapi({ description: `The release post's caption. ${LINK}` }),
    updatedBy: z.uuid().nullable().openapi({
      description: "The user who last changed it; null while it is still Troupe's own.",
    }),
    updatedAt: z.iso.datetime().nullable(),
    version: z
      .number()
      .int()
      .openapi({
        description:
          "Troupe's own template is version 1. Also sent as the ETag of the kit: send it back in " +
          'If-Match to replace the template.',
        example: 2,
      }),
  })
  .openapi('KitTemplate', {
    description:
      "The project's kit template (#52), which its owners write: every member's texts start " +
      'from it.',
  });

const KitTextSchema = z
  .object({
    text: z.string().openapi({
      description:
        'Ready to post, with the member’s link in it. Until the page first opens, `{link}` ' +
        'stays as written. Render it as untrusted text.',
    }),
    written: z.string().openapi({
      description: 'As written, with `{link}` where the link goes: what to edit and send back.',
    }),
    own: z.boolean().openapi({
      description: "Whether the member wrote it, or it is the template's and follows it.",
    }),
  })
  .openapi('KitText');

const MemberKitSchema = z
  .object({
    membershipId: z.uuid(),
    refCode: z.string().openapi({ description: 'The member’s referral code.' }),
    link: z.url().nullable().openapi({
      description: 'The member’s own link to the page; null until the page first opens.',
    }),
    pageStatus: z.enum(PAGE_STATUSES).openapi({
      description: 'Whether the page the link opens is a draft, open, or closed.',
    }),
    autoDmKeyword: z.string().nullable(),
    texts: z.object({
      dmText: KitTextSchema,
      pitchCaption: KitTextSchema,
      releaseCaption: KitTextSchema,
    }),
    releasePostUrl: z
      .url()
      .nullable()
      .openapi({
        description:
          'Where the member posted their part on release day: an https link that Troupe never ' +
          'opens. Show it as a link that opens outside the app.',
      }),
    releasePostedAt: z.iso.datetime().nullable(),
    via: z
      .enum(ACTOR_CHANNELS)
      .nullable()
      .openapi({
        description:
          'How the member last changed their kit: `web` in the app, `claude_code` by their own ' +
          'Claude Code; null while they never have.',
      }),
    updatedAt: z.iso.datetime().nullable(),
  })
  .openapi('MemberKit', { description: 'One member’s own kit: their link and their texts.' });

const KitSchema = z
  .object({
    template: KitTemplateSchema,
    kit: MemberKitSchema,
    counts: z
      .object({
        visits: z.number().int().openapi({
          description: 'Visits to the page through the member’s link, from outside the project.',
        }),
        applications: z.number().int().openapi({
          description: 'Applications made through the member’s link, whatever became of them.',
        }),
        backers: z.number().int().openapi({
          description: 'Active pledges to the project’s campaign that came through the link (#97).',
        }),
      })
      .openapi({ description: 'What the member’s link brought in so far.' }),
    releaseDate: IsoDate.nullable().openapi({
      description: 'The day everyone posts their part, from the agreement in force; null without.',
    }),
  })
  .openapi('Kit', {
    description:
      "The caller's own pitch and release kit (#52), with the project's template. Troupe never " +
      'posts, sends a DM, or opens the links members give it: members post their part themselves.',
  });

const KitTemplateInputSchema = z
  .strictObject({
    autoDmKeyword: z
      .string()
      .nullable()
      .openapi({
        description: `One word of letters and digits, up to ${MAX_AUTO_DM_KEYWORD_LENGTH}; null or blank for none.`,
        example: 'NIGHT',
      }),
    dmText: z
      .string()
      .nullable()
      .openapi({
        description: `Up to ${MAX_KIT_TEXT_LENGTH} characters; null or blank for Troupe's own. ${LINK}`,
      }),
    pitchCaption: z
      .string()
      .nullable()
      .openapi({
        description: `Up to ${MAX_KIT_TEXT_LENGTH} characters; null or blank for Troupe's own. ${LINK}`,
      }),
    releaseCaption: z
      .string()
      .nullable()
      .openapi({
        description: `Up to ${MAX_KIT_TEXT_LENGTH} characters; null or blank for Troupe's own. ${LINK}`,
      }),
  })
  .openapi('KitTemplateInput');

const OwnText = z
  .string()
  .nullable()
  .optional()
  .openapi({
    description:
      `The member's own, up to ${MAX_KIT_TEXT_LENGTH} characters; null or blank to go back to ` +
      `the template's. ${LINK}`,
  });

const MemberKitChangesSchema = z
  .strictObject({ dmText: OwnText, pitchCaption: OwnText, releaseCaption: OwnText })
  .openapi('MemberKitChanges', { description: 'Only the texts given change.' });

const ReleasePostSchema = z
  .strictObject({
    url: z.string().openapi({
      description: `The https link to the member’s post, up to ${MAX_RELEASE_POST_URL_LENGTH} characters.`,
      example: 'https://www.youtube.com/watch?v=nightmarket',
    }),
  })
  .openapi('ReleasePost');

const ReleaseBoardSchema = z
  .object({
    releaseDate: IsoDate.nullable().openapi({
      description: 'The day everyone posts their part, from the agreement in force; null without.',
    }),
    members: z.array(
      z.object({
        membershipId: z.uuid(),
        person: PersonSchema,
        releasePostUrl: z
          .url()
          .nullable()
          .openapi({
            description:
              'Where they posted their part: an https link that Troupe never opens. Show it as a ' +
              'link that opens outside the app.',
          }),
        releasePostedAt: z.iso.datetime().nullable(),
      }),
    ),
  })
  .openapi('ReleaseBoard', {
    description: 'Who in the project has posted their part on release day, earliest joined first.',
  });

const ProjectParamsSchema = z.object({
  projectId: z.uuid().openapi({ param: { name: 'projectId', in: 'path' } }),
});

const kitResponse = (description: string) => ({
  description,
  headers: ETagHeaderSchema,
  content: { 'application/json': { schema: KitSchema } },
});

const getKit = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/kit',
  tags: ['Kits'],
  summary: 'Your pitch and release kit',
  description:
    'Your own link and texts, and what your link brought in, with the template. Everyone in the ' +
    "project has one, those still joining it too. The ETag is the template's version.",
  request: { params: ProjectParamsSchema },
  responses: {
    200: kitResponse('Your kit.'),
    ...problemResponses(400, 401, 404, 429, 502),
  },
});

const setTemplate = createRoute({
  method: 'put',
  path: '/api/v1/projects/{projectId}/kit/template',
  tags: ['Kits'],
  summary: "Replace the kit's template",
  description:
    'Owners only, in the web app, as of the version in If-Match. Each member’s texts that they ' +
    'kept follow it. Every rule broken is reported at once (422 `kit_invalid`). The same ' +
    'template again changes nothing.',
  request: {
    params: ProjectParamsSchema,
    headers: IfMatchHeaderSchema,
    body: { required: true, content: { 'application/json': { schema: KitTemplateInputSchema } } },
  },
  responses: {
    200: {
      description: 'The template.',
      headers: ETagHeaderSchema,
      content: { 'application/json': { schema: KitTemplateSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 409, 412, 422, 429, 502),
  },
});

const updateMyKit = createRoute({
  method: 'patch',
  path: '/api/v1/projects/{projectId}/kit/me',
  tags: ['Kits'],
  summary: 'Rewrite your own texts',
  description:
    "Each text given becomes your own; null or blank goes back to the template's. Also through " +
    'your own Claude Code. Every rule broken is reported at once (422 `kit_invalid`).',
  request: {
    params: ProjectParamsSchema,
    body: { required: true, content: { 'application/json': { schema: MemberKitChangesSchema } } },
  },
  responses: {
    200: kitResponse('Your kit.'),
    ...problemResponses(400, 401, 404, 409, 422, 429, 502),
  },
});

const markReleasePosted = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/kit/me/release-post',
  tags: ['Kits'],
  summary: 'Mark your part posted',
  description:
    'On release day, once your part is up: its https link (422 `release_post_invalid` ' +
    'otherwise), which everyone in the project sees and Troupe never opens. Posting again moves ' +
    'the link.',
  request: {
    params: ProjectParamsSchema,
    body: { required: true, content: { 'application/json': { schema: ReleasePostSchema } } },
  },
  responses: {
    200: kitResponse('Your kit, posted.'),
    ...problemResponses(400, 401, 404, 409, 422, 429, 502),
  },
});

const getReleaseBoard = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/kit/release',
  tags: ['Kits'],
  summary: 'Who has posted their part',
  description: 'Everyone in the project, and where each has posted their part on release day.',
  request: { params: ProjectParamsSchema },
  responses: {
    200: {
      description: 'The release board.',
      content: { 'application/json': { schema: ReleaseBoardSchema } },
    },
    ...problemResponses(400, 401, 404, 429, 502),
  },
});

function toTemplate(template: KitTemplate): z.infer<typeof KitTemplateSchema> {
  return {
    autoDmKeyword: template.autoDmKeyword,
    dmText: template.dmText,
    pitchCaption: template.pitchCaption,
    releaseCaption: template.releaseCaption,
    updatedBy: template.updatedBy,
    updatedAt: template.updatedAt?.toISOString() ?? null,
    version: template.version,
  };
}

function toKit({ template, kit, counts, releaseDate }: KitView): z.infer<typeof KitSchema> {
  return {
    template: toTemplate(template),
    kit: {
      membershipId: kit.membershipId,
      refCode: kit.refCode,
      link: kit.link,
      pageStatus: kit.pageStatus,
      autoDmKeyword: kit.autoDmKeyword,
      texts: kit.texts,
      releasePostUrl: kit.releasePostUrl,
      releasePostedAt: kit.releasePostedAt?.toISOString() ?? null,
      via: kit.via,
      updatedAt: kit.updatedAt?.toISOString() ?? null,
    },
    counts,
    releaseDate,
  };
}

function toBoard({ releaseDate, members }: ReleaseBoard): z.infer<typeof ReleaseBoardSchema> {
  return {
    releaseDate,
    members: members.flatMap(({ membership, user, releasePostUrl, releasePostedAt }) => {
      const person = toPerson(user);
      return person === null
        ? []
        : [
            {
              membershipId: membership.id,
              person,
              releasePostUrl,
              releasePostedAt: releasePostedAt?.toISOString() ?? null,
            },
          ];
    }),
  };
}

/** The pitch and release kit (#52). */
export function registerKitRoutes(app: OpenAPIHono<AppEnv>, kits: KitService): void {
  app.openapi(getKit, async (c) => {
    const view = await kits.get(actorOf(c), c.req.valid('param').projectId);
    setETag(c, view.template.version);
    return c.json(toKit(view), 200);
  });

  app.openapi(setTemplate, async (c) => {
    const { projectId } = c.req.valid('param');
    const version = versionFromIfMatch(c.req.valid('header')['if-match']);
    const template = await kits.setTemplate(actorOf(c), projectId, c.req.valid('json'), version);
    setETag(c, template.version);
    return c.json(toTemplate(template), 200);
  });

  app.openapi(updateMyKit, async (c) => {
    const { projectId } = c.req.valid('param');
    const view = await kits.updateMine(actorOf(c), projectId, c.req.valid('json'));
    setETag(c, view.template.version);
    return c.json(toKit(view), 200);
  });

  app.openapi(markReleasePosted, async (c) => {
    const { projectId } = c.req.valid('param');
    const view = await kits.markReleasePosted(actorOf(c), projectId, c.req.valid('json').url);
    setETag(c, view.template.version);
    return c.json(toKit(view), 200);
  });

  app.openapi(getReleaseBoard, async (c) => {
    const board = await kits.releaseBoard(actorOf(c), c.req.valid('param').projectId);
    return c.json(toBoard(board), 200);
  });
}
