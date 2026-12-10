import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import type { MiddlewareHandler } from 'hono';
import {
  APPLICATION_FILES_BYTES,
  APPLICATION_STATUSES,
  APPLICATIONS_PER_DAY,
  type Application,
  MAX_ANSWER_LENGTH,
  MAX_APPLICATION_FILES,
  MAX_APPLICATION_VIDEO_URL_LENGTH,
  MAX_DECLINE_MESSAGE_LENGTH,
  MAX_SAMPLE_LINK_LENGTH,
  MAX_SAMPLE_LINKS,
  UNUSED_APPLICATION_FILE_TTL_MS,
} from '../../domain/applications.js';
import { type Asset, formatBytes, MEDIA_TYPE_NAMES } from '../../domain/assets.js';
import type {
  ApplicationReview,
  ApplicationReviewDetails,
  ApplicationService,
  OwnApplication,
  OwnApplicationDetails,
} from '../../services/applications.js';
import { actorOf } from '../middleware/authentication.js';
import { PageQuerySchema, problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';
import {
  AssetSchema,
  DownloadSchema,
  toAsset,
  toTicket,
  UploadRequestSchema,
  UploadTicketSchema,
} from './assets.js';

/** Where people apply, through a project page's link (#93). Its token is never logged (ADR 0025). */
export const PAGES_PATH = '/api/v1/pages';

const hours = (ms: number) => ms / (60 * 60_000);

const WEB_ONLY =
  'In the web app only: no Claude Code applies, withdraws or decides (403 `agent_not_allowed`).';

const ApplicationFileSchema = z
  .object({
    id: z.uuid(),
    name: z.string().openapi({ example: 'Showreel.pdf' }),
    mediaType: z.enum(MEDIA_TYPE_NAMES).openapi({ example: 'application/pdf' }),
    size: z.number().int().openapi({ description: 'In bytes.', example: 482_133 }),
  })
  .openapi('ApplicationFile', {
    description: 'A file sent with an application. Its `…/files/{fileId}/download` gives a URL.',
  });

const RoleRefSchema = z.object({
  id: z.uuid(),
  title: z.string().openapi({ description: "The role's title now.", example: 'Editor' }),
});

const STATUS = z.enum(APPLICATION_STATUSES).openapi({
  description:
    '`open` until the owners decide or the applicant withdraws it; then `accepted`, `declined` ' +
    'or `withdrawn`.',
});

/** What the applicant sent, and what became of it. */
const sent = {
  videoUrl: z
    .string()
    .nullable()
    .openapi({
      description:
        "The applicant's video, where they posted it: why they're interested, and what they " +
        'could do. Troupe stores only the link and never opens it. Show it as an untrusted link.',
    }),
  answers: z.array(z.string()).openapi({
    description:
      "One answer to each of the role's questions, in their order then. Untrusted text, shown " +
      'as written.',
  }),
  sampleLinks: z.array(z.string()).openapi({
    description: 'https links to their work. Show them as untrusted links.',
  }),
  adultConfirmedAt: z.iso.datetime().nullable().openapi({
    description: 'When they confirmed they are 18 or older; null if they did not.',
  }),
  declineMessage: z.string().nullable().openapi({
    description: 'What the owners wrote to the applicant when they declined it, if anything.',
  }),
  createdAt: z.iso.datetime(),
  decidedAt: z.iso.datetime().nullable().openapi({ description: 'When it stopped being open.' }),
};

const own = {
  id: z.uuid(),
  project: z.object({ id: z.uuid(), title: z.string() }),
  role: RoleRefSchema,
  status: STATUS,
  ...sent,
};

const OWN_DESCRIPTION =
  'An application of yours. It says nothing of who brought you, or of which owner decided.';

const OwnApplicationSchema = z
  .object(own)
  .openapi('OwnApplication', { description: OWN_DESCRIPTION });

const OwnApplicationDetailsSchema = z
  .object({ ...own, files: z.array(ApplicationFileSchema) })
  .openapi('OwnApplicationDetails', { description: `${OWN_DESCRIPTION} With its files.` });

const OwnApplicationPageSchema = z
  .object({ items: z.array(OwnApplicationSchema), nextCursor: z.string().nullable() })
  .openapi('OwnApplicationPage');

const ApplicantSchema = z
  .object({
    userId: z.uuid(),
    displayName: z.string().openapi({ example: 'Grace Hopper' }),
    handle: z
      .string()
      .nullable()
      .openapi({
        description:
          'While the application is open, and they have one: their profile, which owners may open ' +
          'until the application closes.',
      }),
    avatarUrl: z
      .string()
      .nullable()
      .openapi({ description: 'Only while the application is open.' }),
  })
  .openapi('Applicant', { description: 'Who applied: their name always, more while it is open.' });

const ReferrerSchema = z
  .object({
    membershipId: z.uuid(),
    userId: z.uuid(),
    displayName: z.string(),
  })
  .openapi('Referrer', {
    description:
      'The member whose link brought the applicant, while they are still in the project.',
  });

const review = {
  id: z.uuid(),
  role: RoleRefSchema,
  applicant: ApplicantSchema,
  referrer: ReferrerSchema.nullable(),
  status: STATUS,
  ...sent,
  decidedBy: z.uuid().nullable().openapi({
    description: 'Who closed it: an owner, or the applicant withdrawing it.',
  }),
  fileCount: z.number().int().openapi({ description: 'How many files the applicant sent.' }),
};

const ApplicationReviewSchema = z
  .object(review)
  .openapi('ApplicationReview', { description: "One of the project's applications." });

const ApplicationReviewDetailsSchema = z
  .object({ ...review, files: z.array(ApplicationFileSchema) })
  .openapi('ApplicationReviewDetails', {
    description: "One of the project's applications, with the files the applicant sent.",
  });

const ApplicationReviewPageSchema = z
  .object({ items: z.array(ApplicationReviewSchema), nextCursor: z.string().nullable() })
  .openapi('ApplicationReviewPage');

const ApplyRequestSchema = z
  .strictObject({
    roleId: z.string().openapi({
      description: "One of the page's open roles; any other is 404 `role_not_found`.",
    }),
    videoUrl: z
      .string()
      .nullable()
      .optional()
      .openapi({
        description:
          `An https link to your video, up to ${MAX_APPLICATION_VIDEO_URL_LENGTH} characters: ` +
          "why you're interested, and what you could do. Needed when the role's " +
          '`videoRequired`.',
        example: 'https://www.youtube.com/watch?v=hello',
      }),
    answers: z
      .array(z.string())
      .optional()
      .openapi({
        description:
          "One answer to each of the role's questions, in their order, each up to " +
          `${MAX_ANSWER_LENGTH} characters.`,
      }),
    sampleLinks: z
      .array(z.string())
      .optional()
      .openapi({
        description:
          `Up to ${MAX_SAMPLE_LINKS} https links to your work, each up to ` +
          `${MAX_SAMPLE_LINK_LENGTH} characters.`,
      }),
    assetIds: z
      .array(z.string())
      .optional()
      .openapi({
        description: `Up to ${MAX_APPLICATION_FILES} files you uploaded on this page and completed.`,
      }),
    adultConfirmed: z.boolean().optional().openapi({
      description: "That you are 18 or older: needed for a role that's `adultsOnly`.",
    }),
    ref: z
      .string()
      .nullable()
      .optional()
      .openapi({
        description:
          "The `ref` of the link that brought you. One that isn't a current member's is dropped, " +
          'and the application still goes in.',
      }),
  })
  .openapi('ApplicationRequest');

const DeclineRequestSchema = z
  .strictObject({
    message: z
      .string()
      .nullable()
      .optional()
      .openapi({
        description:
          `Up to ${MAX_DECLINE_MESSAGE_LENGTH} characters for the applicant, who reads it with ` +
          'their application. It is never emailed.',
      }),
  })
  .openapi('DeclineRequest');

const ApplicationsQuerySchema = PageQuerySchema.extend({
  roleId: z.uuid().optional().openapi({ description: "One role's applications alone." }),
  status: z.enum(APPLICATION_STATUSES).optional().openapi({ description: 'One status alone.' }),
});

const PageParamsSchema = z.object({
  token: z
    .string()
    .max(4_096)
    .openapi({ param: { name: 'token', in: 'path' }, description: "From the page's link." }),
});
const PageUploadParamsSchema = PageParamsSchema.extend({
  assetId: z.uuid().openapi({ param: { name: 'assetId', in: 'path' } }),
});
const OwnParamsSchema = z.object({
  applicationId: z.uuid().openapi({ param: { name: 'applicationId', in: 'path' } }),
});
const OwnFileParamsSchema = OwnParamsSchema.extend({
  fileId: z.uuid().openapi({ param: { name: 'fileId', in: 'path' } }),
});
const ProjectParamsSchema = z.object({
  projectId: z.uuid().openapi({ param: { name: 'projectId', in: 'path' } }),
});
const ApplicationParamsSchema = ProjectParamsSchema.extend({
  applicationId: z.uuid().openapi({ param: { name: 'applicationId', in: 'path' } }),
});
const FileParamsSchema = ApplicationParamsSchema.extend({
  fileId: z.uuid().openapi({ param: { name: 'fileId', in: 'path' } }),
});

const PAGE_RULE =
  'A draft, closed or rotated page, and a link that never was one, are the same 404 ' +
  "`page_not_found`. The project's members can't apply to it (409 `already_member`), nor " +
  'anyone to a done project (409 `project_done`).';

const json = <T extends z.ZodType>(description: string, schema: T) => ({
  description,
  content: { 'application/json': { schema } },
});

const requestUpload = createRoute({
  method: 'post',
  path: `${PAGES_PATH}/{token}/uploads`,
  tags: ['Applications'],
  summary: 'Start uploading a file for an application',
  description:
    "A file goes up as a project's files do (`…/assets/uploads`), on the page's link: this, " +
    'then a PUT of the file to `upload.url` with `upload.headers`, then `…/complete`. It stays ' +
    'yours alone until it goes in an application, and is deleted if it goes in none within ' +
    `${hours(UNUSED_APPLICATION_FILE_TTL_MS)} hours. Your files waiting to go in an ` +
    `application to the project hold ${MAX_APPLICATION_FILES} files and ` +
    `${formatBytes(APPLICATION_FILES_BYTES)} in all (409 \`application_files_full\`). A video ` +
    'is shared as a link, never uploaded (422 `asset_invalid`, `video_not_allowed`). ' +
    `${PAGE_RULE} ${WEB_ONLY}`,
  request: {
    params: PageParamsSchema,
    body: { required: true, content: { 'application/json': { schema: UploadRequestSchema } } },
  },
  responses: {
    201: json('Your pending file, and where to send it.', UploadTicketSchema),
    ...problemResponses(400, 401, 403, 404, 409, 422, 429, 502, 503),
  },
});

const completeUpload = createRoute({
  method: 'post',
  path: `${PAGES_PATH}/{token}/uploads/{assetId}/complete`,
  tags: ['Applications'],
  summary: 'Complete an upload for an application',
  description:
    'Once the PUT succeeded: checks that storage holds the file announced, as for a ' +
    "project's files (409 `upload_missing`, 422 `upload_mismatch`). Only its uploader " +
    'completes it; anyone else gets 404 `asset_not_found`. Completing a ready file returns it. ' +
    `${PAGE_RULE} ${WEB_ONLY}`,
  request: { params: PageUploadParamsSchema },
  responses: {
    200: json('The file, ready to go in your application.', AssetSchema),
    ...problemResponses(400, 401, 403, 404, 409, 422, 429, 502, 503),
  },
});

const apply = createRoute({
  method: 'post',
  path: `${PAGES_PATH}/{token}/applications`,
  tags: ['Applications'],
  summary: 'Apply for a role',
  description:
    "For one of the page's open roles, keeping the role's rules: its questions answered, a " +
    'video link when it wants one, and that you are 18 or older for an adults-only role ' +
    "(422 `application_invalid`). Files are your own completed uploads on this page that aren't " +
    'in an application yet. One open application per project: withdraw it to apply for another ' +
    `role (409 \`application_exists\`). Anyone applies at most ${APPLICATIONS_PER_DAY} times ` +
    'a day, across projects (429 `too_many_applications`, with `Retry-After`). The owners are ' +
    `told. ${PAGE_RULE} ${WEB_ONLY}`,
  request: {
    params: PageParamsSchema,
    body: { required: true, content: { 'application/json': { schema: ApplyRequestSchema } } },
  },
  responses: {
    201: json('Your application, open.', OwnApplicationDetailsSchema),
    ...problemResponses(400, 401, 403, 404, 409, 422, 429, 502),
  },
});

const listOwn = createRoute({
  method: 'get',
  path: '/api/v1/me/applications',
  tags: ['Applications'],
  summary: 'List your applications',
  description: `Yours, to every project, newest first, whatever became of them. ${WEB_ONLY}`,
  request: { query: PageQuerySchema },
  responses: {
    200: json('A page of your applications.', OwnApplicationPageSchema),
    ...problemResponses(400, 401, 403, 429, 502),
  },
});

const getOwn = createRoute({
  method: 'get',
  path: '/api/v1/me/applications/{applicationId}',
  tags: ['Applications'],
  summary: 'Read one of your applications',
  description:
    "With its files. Anyone else's application is 404 `application_not_found`. " + WEB_ONLY,
  request: { params: OwnParamsSchema },
  responses: {
    200: json('Your application.', OwnApplicationDetailsSchema),
    ...problemResponses(400, 401, 403, 404, 429, 502),
  },
});

const withdraw = createRoute({
  method: 'post',
  path: '/api/v1/me/applications/{applicationId}/withdraw',
  tags: ['Applications'],
  summary: 'Withdraw one of your applications',
  description:
    'While it is open. One withdrawn already is returned as it is; one accepted or declined ' +
    'is 409 `application_closed`. The owners see it withdrawn, and you may apply to the ' +
    `project again, for any role. ${WEB_ONLY}`,
  request: { params: OwnParamsSchema },
  responses: {
    200: json('Your application, withdrawn.', OwnApplicationDetailsSchema),
    ...problemResponses(400, 401, 403, 404, 409, 429, 502),
  },
});

const downloadOwn = createRoute({
  method: 'get',
  path: '/api/v1/me/applications/{applicationId}/files/{fileId}/download',
  tags: ['Applications'],
  summary: 'Get a URL to download a file you sent',
  description:
    "As for a project's files, a URL that works for a few minutes and serves the file as an " +
    `attachment. ${WEB_ONLY}`,
  request: { params: OwnFileParamsSchema },
  responses: {
    200: json('Where to download the file from.', DownloadSchema),
    ...problemResponses(400, 401, 403, 404, 429, 502, 503),
  },
});

const OWNERS_ONLY = 'Owners only, in the web app.';

const listApplications = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/applications',
  tags: ['Applications'],
  summary: "List the project's applications",
  description:
    `${OWNERS_ONLY} Newest first, of one role or status, or all of them. The applicant's ` +
    'handle and picture show only while their application is open.',
  request: { params: ProjectParamsSchema, query: ApplicationsQuerySchema },
  responses: {
    200: json('A page of applications.', ApplicationReviewPageSchema),
    ...problemResponses(400, 401, 403, 404, 429, 502),
  },
});

const getApplication = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/applications/{applicationId}',
  tags: ['Applications'],
  summary: 'Read an application',
  description: `${OWNERS_ONLY} With the files the applicant sent.`,
  request: { params: ApplicationParamsSchema },
  responses: {
    200: json('The application.', ApplicationReviewDetailsSchema),
    ...problemResponses(400, 401, 403, 404, 429, 502),
  },
});

const declineApplication = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/applications/{applicationId}/decline',
  tags: ['Applications'],
  summary: 'Decline an application',
  description:
    `${OWNERS_ONLY} While it is open, with a message to the applicant if you write one ` +
    '(422 `decline_invalid`). One declined already is returned as it is; one accepted or ' +
    'withdrawn is 409 `application_closed`. The applicant is told that the project did not ' +
    'pick them, without which owner decided.',
  request: {
    params: ApplicationParamsSchema,
    body: { required: true, content: { 'application/json': { schema: DeclineRequestSchema } } },
  },
  responses: {
    200: json('The application, declined.', ApplicationReviewDetailsSchema),
    ...problemResponses(400, 401, 403, 404, 409, 422, 429, 502),
  },
});

const acceptApplication = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/applications/{applicationId}/accept',
  tags: ['Applications'],
  summary: 'Accept an application',
  description:
    `${OWNERS_ONLY} While it is open, its applicant joins the project as someone joining (#94), ` +
    'picked for the role they applied for, and is told who accepted them. They read the ' +
    'project, its roles, members and terms, and see the plan and the work once terms that ' +
    'include them are agreed; terms open now no longer name everyone, so they are cancelled. ' +
    "Filling the role's last slot closes it. A closed role with a slot left still takes those " +
    'who applied before it closed; with none left it is 409 `role_full`. One accepted already ' +
    'is returned as it is; one declined or withdrawn is 409 `application_closed`. Someone in ' +
    'the project already is 409 `already_member`, a full project 409 `project_full`, and an ' +
    'applicant who deleted their account 409 `applicant_gone`.',
  request: { params: ApplicationParamsSchema },
  responses: {
    200: json('The application, accepted.', ApplicationReviewDetailsSchema),
    ...problemResponses(400, 401, 403, 404, 409, 429, 502),
  },
});

const downloadFile = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/applications/{applicationId}/files/{fileId}/download',
  tags: ['Applications'],
  summary: 'Get a URL to download a file an applicant sent',
  description:
    `${OWNERS_ONLY} As for a project's files, a URL that works for a few minutes and serves ` +
    'the file as an attachment, never shown in the browser.',
  request: { params: FileParamsSchema },
  responses: {
    200: json('Where to download the file from.', DownloadSchema),
    ...problemResponses(400, 401, 403, 404, 429, 502, 503),
  },
});

function filesOf(files: readonly Asset[]): z.infer<typeof ApplicationFileSchema>[] {
  return files.flatMap(({ id, file }) =>
    file === null ? [] : [{ id, name: file.name, mediaType: file.mediaType, size: file.size }],
  );
}

function sentOf(application: Application) {
  return {
    videoUrl: application.videoUrl,
    answers: [...application.answers],
    sampleLinks: [...application.sampleLinks],
    adultConfirmedAt: application.adultConfirmedAt?.toISOString() ?? null,
    declineMessage: application.declineMessage,
    createdAt: application.createdAt.toISOString(),
    decidedAt: application.decidedAt?.toISOString() ?? null,
  };
}

function toOwn({
  application,
  projectTitle,
  roleTitle,
}: OwnApplication): z.infer<typeof OwnApplicationSchema> {
  return {
    id: application.id,
    project: { id: application.projectId, title: projectTitle },
    role: { id: application.roleId, title: roleTitle },
    status: application.status,
    ...sentOf(application),
  };
}

function toOwnDetails(view: OwnApplicationDetails): z.infer<typeof OwnApplicationDetailsSchema> {
  return { ...toOwn(view), files: filesOf(view.files) };
}

function toReview({
  application,
  roleTitle,
  applicant,
  referrer,
  fileCount,
}: ApplicationReview): z.infer<typeof ApplicationReviewSchema> {
  return {
    id: application.id,
    role: { id: application.roleId, title: roleTitle },
    applicant: {
      userId: applicant.id,
      displayName: applicant.displayName,
      handle: applicant.handle,
      avatarUrl: applicant.avatarUrl,
    },
    referrer:
      referrer === null
        ? null
        : {
            membershipId: referrer.membershipId,
            userId: referrer.userId,
            displayName: referrer.displayName,
          },
    status: application.status,
    ...sentOf(application),
    decidedBy: application.decidedBy,
    fileCount,
  };
}

function toReviewDetails(
  view: ApplicationReviewDetails,
): z.infer<typeof ApplicationReviewDetailsSchema> {
  return { ...toReview(view), files: filesOf(view.files) };
}

/**
 * Applications (#93): applying through a project page's link, an applicant's own applications,
 * and the owners' reads and decisions.
 *
 * @param pageLimit counts requests per address on a page's link, with the page's own views
 */
export function registerApplicationRoutes(
  app: OpenAPIHono<AppEnv>,
  applications: ApplicationService,
  pageLimit: MiddlewareHandler<AppEnv>,
): void {
  app.use(`${PAGES_PATH}/*`, pageLimit);

  app.openapi(requestUpload, async (c) => {
    const { token } = c.req.valid('param');
    const ticket = await applications.requestUpload(actorOf(c), token, c.req.valid('json'));
    return c.json(toTicket(ticket), 201);
  });

  app.openapi(completeUpload, async (c) => {
    const { token, assetId } = c.req.valid('param');
    return c.json(toAsset(await applications.completeUpload(actorOf(c), token, assetId)), 200);
  });

  app.openapi(apply, async (c) => {
    const { token } = c.req.valid('param');
    const applied = await applications.apply(actorOf(c), token, c.req.valid('json'));
    return c.json(toOwnDetails(applied), 201);
  });

  app.openapi(listOwn, async (c) => {
    const page = await applications.listOwn(actorOf(c), c.req.valid('query'));
    return c.json({ items: page.items.map(toOwn), nextCursor: page.nextCursor }, 200);
  });

  app.openapi(getOwn, async (c) => {
    const { applicationId } = c.req.valid('param');
    return c.json(toOwnDetails(await applications.getOwn(actorOf(c), applicationId)), 200);
  });

  app.openapi(withdraw, async (c) => {
    const { applicationId } = c.req.valid('param');
    return c.json(toOwnDetails(await applications.withdraw(actorOf(c), applicationId)), 200);
  });

  app.openapi(downloadOwn, async (c) => {
    const { applicationId, fileId } = c.req.valid('param');
    const download = await applications.downloadOwn(actorOf(c), applicationId, fileId);
    // A signed URL is a credential for a while: nothing keeps it.
    c.header('Cache-Control', 'private, no-store');
    return c.json({ url: download.url, expiresAt: download.expiresAt.toISOString() }, 200);
  });

  app.openapi(listApplications, async (c) => {
    const { projectId } = c.req.valid('param');
    const page = await applications.list(actorOf(c), projectId, c.req.valid('query'));
    return c.json({ items: page.items.map(toReview), nextCursor: page.nextCursor }, 200);
  });

  app.openapi(getApplication, async (c) => {
    const { projectId, applicationId } = c.req.valid('param');
    const found = await applications.get(actorOf(c), projectId, applicationId);
    return c.json(toReviewDetails(found), 200);
  });

  app.openapi(declineApplication, async (c) => {
    const { projectId, applicationId } = c.req.valid('param');
    const declined = await applications.decline(
      actorOf(c),
      projectId,
      applicationId,
      c.req.valid('json'),
    );
    return c.json(toReviewDetails(declined), 200);
  });

  app.openapi(acceptApplication, async (c) => {
    const { projectId, applicationId } = c.req.valid('param');
    const accepted = await applications.accept(actorOf(c), projectId, applicationId);
    return c.json(toReviewDetails(accepted), 200);
  });

  app.openapi(downloadFile, async (c) => {
    const { projectId, applicationId, fileId } = c.req.valid('param');
    const download = await applications.download(actorOf(c), projectId, applicationId, fileId);
    c.header('Cache-Control', 'private, no-store');
    return c.json({ url: download.url, expiresAt: download.expiresAt.toISOString() }, 200);
  });
}
