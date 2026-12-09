import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import {
  ASSET_KINDS,
  ASSET_STATUSES,
  type Asset,
  DOWNLOAD_URL_TTL_MS,
  formatBytes,
  MAX_ASSET_TITLE_LENGTH,
  MAX_FILE_BYTES,
  MAX_LINK_LENGTH,
  MAX_TASK_ATTACHMENTS,
  MEDIA_TYPE_NAMES,
  PENDING_UPLOAD_TTL_MS,
  PROJECT_STORAGE_BYTES,
  UPLOAD_URL_TTL_MS,
} from '../../domain/assets.js';
import { NotFound } from '../../domain/errors.js';
import { ACTOR_CHANNELS } from '../../domain/users.js';
import type { LocalObjectEndpoints } from '../../ports/storage.js';
import type { AssetService, UploadTicket } from '../../services/assets.js';
import { actorOf } from '../middleware/authentication.js';
import { PUBLIC } from '../openapi.js';
import { PageQuerySchema, problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';

const minutes = (ms: number) => ms / 60_000;

export const AssetSchema = z
  .object({
    id: z.uuid(),
    projectId: z.uuid(),
    kind: z.enum(ASSET_KINDS).openapi({
      description: '`file`: uploaded to Troupe. `link`: an address on the web.',
      example: 'file',
    }),
    status: z.enum(ASSET_STATUSES).openapi({
      description:
        "`ready`: the project's. `pending`: an upload not completed yet, which only its " +
        'uploader sees.',
      example: 'ready',
    }),
    title: z.string().openapi({ example: 'Cover art.png' }),
    file: z
      .object({
        name: z.string().openapi({
          description: 'The name it downloads under, with its extension.',
          example: 'Cover art.png',
        }),
        mediaType: z.enum(MEDIA_TYPE_NAMES).openapi({ example: 'image/png' }),
        size: z.number().int().openapi({ description: 'In bytes.', example: 482_133 }),
      })
      .nullable()
      .openapi({ description: 'For a file; null for a link.' }),
    url: z
      .string()
      .nullable()
      .openapi({
        description:
          "A link's address; null for a file, which `…/download` gives a URL for. Show it as an " +
          'untrusted link.',
        example: 'https://www.figma.com/file/abc',
      }),
    addedBy: z.uuid(),
    via: z.enum(ACTOR_CHANNELS).openapi({
      description: "`web` in the app, `claude_code` by the member's own Claude Code.",
    }),
    createdAt: z.iso.datetime(),
    addedAt: z.iso.datetime().nullable().openapi({
      description: 'When the project got it; null while an upload is pending.',
    }),
    expiresAt: z.iso.datetime().nullable().openapi({
      description: 'A pending upload not completed by then goes; null once ready.',
    }),
  })
  .openapi('Asset');

const AssetPageSchema = z
  .object({ items: z.array(AssetSchema), nextCursor: z.string().nullable() })
  .openapi('AssetPage');

const AssetListSchema = z.object({ items: z.array(AssetSchema) }).openapi('AssetList');

export const UploadTicketSchema = z
  .object({
    asset: AssetSchema,
    upload: z
      .object({
        method: z.literal('PUT'),
        url: z.string().openapi({
          description:
            'Send the file here with one PUT, the file itself as the body, before `expiresAt`.',
        }),
        headers: z.record(z.string(), z.string()).openapi({
          description: 'Send these headers exactly as they are: the URL is signed for them.',
          example: { 'Content-Type': 'image/png' },
        }),
        expiresAt: z.iso.datetime(),
      })
      .openapi('SignedUpload'),
  })
  .openapi('UploadTicket');

export const UploadRequestSchema = z
  .strictObject({
    filename: z.string().openapi({
      description:
        "The file's name (`File.name`): it keeps its extension, which must fit its type, and " +
        'loses any folders.',
      example: 'Cover art.png',
    }),
    contentType: z
      .string()
      .optional()
      .openapi({
        description:
          "The file's type (`File.type`). Left out, empty or `application/octet-stream`, it " +
          'comes from the extension.',
        example: 'image/png',
      }),
    size: z.number().int().openapi({ description: 'In bytes (`File.size`).', example: 482_133 }),
    title: z
      .string()
      .nullable()
      .optional()
      .openapi({
        description: `Up to ${MAX_ASSET_TITLE_LENGTH} characters; the file's name if left out.`,
      }),
  })
  .openapi('UploadRequest');

const LinkRequestSchema = z
  .strictObject({
    url: z.string().openapi({
      description: `An http or https address, up to ${MAX_LINK_LENGTH.toLocaleString('en')} characters.`,
      example: 'https://www.figma.com/file/abc',
    }),
    title: z
      .string()
      .nullable()
      .optional()
      .openapi({
        description:
          `Up to ${MAX_ASSET_TITLE_LENGTH} characters; its address (without \`www.\`) if ` +
          'left out.',
      }),
  })
  .openapi('LinkRequest');

export const DownloadSchema = z
  .object({
    url: z.string().openapi({
      description:
        'Open it (navigate to it) before `expiresAt`: it serves the file as an attachment, ' +
        'under its name.',
    }),
    expiresAt: z.iso.datetime(),
  })
  .openapi('Download');

const ProjectParamsSchema = z.object({
  projectId: z.uuid().openapi({ param: { name: 'projectId', in: 'path' } }),
});
const AssetParamsSchema = ProjectParamsSchema.extend({
  assetId: z.uuid().openapi({ param: { name: 'assetId', in: 'path' } }),
});
const TaskParamsSchema = ProjectParamsSchema.extend({
  taskId: z.uuid().openapi({ param: { name: 'taskId', in: 'path' } }),
});
const AttachmentParamsSchema = TaskParamsSchema.extend({
  assetId: z.uuid().openapi({ param: { name: 'assetId', in: 'path' } }),
});
const TokenParamsSchema = z.object({
  token: z
    .string()
    .max(4_096)
    .openapi({ param: { name: 'token', in: 'path' } }),
});

const AssetsQuerySchema = PageQuerySchema.extend({
  kind: z.enum(ASSET_KINDS).optional().openapi({ description: 'Files or links alone.' }),
});

const assetResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: AssetSchema } },
});

const LIMITS =
  `Images up to ${formatBytes(MAX_FILE_BYTES.image)}, PDFs and Office documents up to ` +
  `${formatBytes(MAX_FILE_BYTES.document)}, text and captions up to ` +
  `${formatBytes(MAX_FILE_BYTES.text)}, audio up to ${formatBytes(MAX_FILE_BYTES.audio)}, ` +
  `video and ZIP files up to ${formatBytes(MAX_FILE_BYTES.video)}; ` +
  `${formatBytes(PROJECT_STORAGE_BYTES)} per project.`;

const requestUpload = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/assets/uploads',
  tags: ['Files'],
  summary: 'Start uploading a file',
  description:
    'Files go to storage directly, in three steps: this, then a PUT of the file to ' +
    '`upload.url` with `upload.headers` (within ' +
    `${minutes(UPLOAD_URL_TTL_MS)} minutes), then \`…/complete\`. ${LIMITS} A file Troupe ` +
    'does not keep, or one too large, is 422 `asset_invalid`; a full project is 409 ' +
    '`storage_full`. The upload counts against the project until it is completed, or for ' +
    `${minutes(PENDING_UPLOAD_TTL_MS) / 60} hours. A server with no file storage answers 503 ` +
    '`storage_not_configured` here, on completing and on downloading; links still work.',
  request: {
    params: ProjectParamsSchema,
    body: { required: true, content: { 'application/json': { schema: UploadRequestSchema } } },
  },
  responses: {
    201: {
      description: 'The pending file, and where to send it.',
      content: { 'application/json': { schema: UploadTicketSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 409, 422, 429, 502, 503),
  },
});

const completeUpload = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/assets/{assetId}/complete',
  tags: ['Files'],
  summary: 'Complete an upload',
  description:
    'Once the PUT succeeded: checks that storage holds the file announced (its size, type and ' +
    "first bytes) and makes it the project's. Before the PUT, 409 `upload_missing`. A different " +
    'file is deleted (422 `upload_mismatch`, saying what differs); the upload stays pending, so ' +
    'send the right file and complete again. Only its uploader completes it; anyone else gets ' +
    '404 `asset_not_found`. Completing a ready file returns it.',
  request: { params: AssetParamsSchema },
  responses: {
    200: assetResponse('The file, now ready.'),
    ...problemResponses(400, 401, 403, 404, 409, 422, 429, 502, 503),
  },
});

const addLink = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/assets/links',
  tags: ['Files'],
  summary: 'Add a link',
  description: 'Any member. Anything but an http or https address is 422 `asset_invalid`.',
  request: {
    params: ProjectParamsSchema,
    body: { required: true, content: { 'application/json': { schema: LinkRequestSchema } } },
  },
  responses: {
    201: assetResponse('The link.'),
    ...problemResponses(400, 401, 403, 404, 409, 422, 429, 502),
  },
});

const listAssets = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/assets',
  tags: ['Files'],
  summary: "The project's files and links",
  description: 'Ready ones, the most recently added first. Agents may read them too.',
  request: { params: ProjectParamsSchema, query: AssetsQuerySchema },
  responses: {
    200: {
      description: 'A page of files and links.',
      content: { 'application/json': { schema: AssetPageSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 422, 429, 502),
  },
});

const getAsset = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/assets/{assetId}',
  tags: ['Files'],
  summary: 'A file or link',
  description: 'A pending upload is 404 `asset_not_found` to all but its uploader.',
  request: { params: AssetParamsSchema },
  responses: {
    200: assetResponse('The file or link.'),
    ...problemResponses(400, 401, 403, 404, 429, 502),
  },
});

const downloadAsset = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/assets/{assetId}/download',
  tags: ['Files'],
  summary: 'Get a URL to download a file',
  description:
    `A URL that works for ${minutes(DOWNLOAD_URL_TTL_MS)} minutes and serves the file as an ` +
    'attachment, so browsers save it rather than show it. Agents may download too. A link is 409 ' +
    '`asset_is_link`; an upload not completed, 409 `upload_incomplete`.',
  request: { params: AssetParamsSchema },
  responses: {
    200: {
      description: 'Where to download the file from.',
      content: { 'application/json': { schema: DownloadSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 409, 429, 502, 503),
  },
});

const deleteAsset = createRoute({
  method: 'delete',
  path: '/api/v1/projects/{projectId}/assets/{assetId}',
  tags: ['Files'],
  summary: 'Delete a file or link',
  description:
    'Members delete what they added, owners anything (403 `not_allowed` otherwise). It comes off ' +
    'every task and message it was attached to. Download URLs already given out work until ' +
    'they expire.',
  request: { params: AssetParamsSchema },
  responses: {
    204: { description: 'It is deleted.' },
    ...problemResponses(400, 401, 403, 404, 409, 429, 502),
  },
});

const listAttachments = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/tasks/{taskId}/attachments',
  tags: ['Files'],
  summary: "A task's files and links",
  description: 'In the order they were attached.',
  request: { params: TaskParamsSchema },
  responses: {
    200: {
      description: 'What is attached to the task.',
      content: { 'application/json': { schema: AssetListSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 429, 502),
  },
});

const attach = createRoute({
  method: 'put',
  path: '/api/v1/projects/{projectId}/tasks/{taskId}/attachments/{assetId}',
  tags: ['Files'],
  summary: 'Attach a file or link to a task',
  description:
    'A ready file or link of the project, by whoever may change the task: its creator, its ' +
    'assignee, or an owner (403 `not_allowed` otherwise). Attaching it again changes nothing. ' +
    `A task holds up to ${MAX_TASK_ATTACHMENTS} (409 \`too_many_attachments\`).`,
  request: { params: AttachmentParamsSchema },
  responses: {
    200: {
      description: 'What is attached to the task now.',
      content: { 'application/json': { schema: AssetListSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 409, 429, 502),
  },
});

const detach = createRoute({
  method: 'delete',
  path: '/api/v1/projects/{projectId}/tasks/{taskId}/attachments/{assetId}',
  tags: ['Files'],
  summary: 'Take a file or link off a task',
  description: 'It stays in the project. One that is not attached is fine.',
  request: { params: AttachmentParamsSchema },
  responses: {
    204: { description: 'It is not attached to the task.' },
    ...problemResponses(400, 401, 403, 404, 409, 429, 502),
  },
});

const LOCAL_ONLY =
  'Only with the local storage driver, in development, whose signed URLs point here; with a ' +
  'bucket, files go to the bucket and this is 404. The URL is the credential: no sign-in.';

const receiveUpload = createRoute({
  method: 'put',
  path: '/api/v1/uploads/{token}',
  tags: ['Files'],
  summary: 'Receive a file at a signed upload URL (local storage)',
  description:
    `${LOCAL_ONLY} Send exactly the Content-Type and Content-Length it was signed for (403 ` +
    '`upload_headers_mismatch`); an expired or altered URL is 403 `url_expired` or `url_invalid`.',
  security: PUBLIC,
  request: {
    params: TokenParamsSchema,
    body: {
      required: true,
      content: { '*/*': { schema: z.string().openapi({ format: 'binary' }) } },
    },
  },
  responses: {
    204: { description: 'The file is stored. Complete the upload next.' },
    ...problemResponses(403, 404, 429, 502),
  },
});

const serveDownload = createRoute({
  method: 'get',
  path: '/api/v1/downloads/{token}',
  tags: ['Files'],
  summary: 'Serve a file at a signed download URL (local storage)',
  description: `${LOCAL_ONLY} An expired or altered URL is 403 \`url_expired\` or \`url_invalid\`.`,
  security: PUBLIC,
  request: { params: TokenParamsSchema },
  responses: {
    200: {
      description: 'The file, as an attachment.',
      content: { 'application/octet-stream': { schema: z.string().openapi({ format: 'binary' }) } },
    },
    ...problemResponses(403, 404, 429, 502),
  },
});

export function toAsset(asset: Asset): z.infer<typeof AssetSchema> {
  return {
    id: asset.id,
    projectId: asset.projectId,
    kind: asset.kind,
    status: asset.status,
    title: asset.title,
    file:
      asset.file === null
        ? null
        : { name: asset.file.name, mediaType: asset.file.mediaType, size: asset.file.size },
    url: asset.url,
    addedBy: asset.addedBy,
    via: asset.via,
    createdAt: asset.createdAt.toISOString(),
    addedAt: asset.addedAt?.toISOString() ?? null,
    expiresAt: asset.expiresAt?.toISOString() ?? null,
  };
}

export function toTicket({ asset, upload }: UploadTicket): z.infer<typeof UploadTicketSchema> {
  return {
    asset: toAsset(asset),
    upload: {
      method: upload.method,
      url: upload.url,
      headers: { ...upload.headers },
      expiresAt: upload.expiresAt.toISOString(),
    },
  };
}

/** What a request to the local driver's routes gets when files are in a bucket. */
function noLocalFiles(method: string, path: string): NotFound {
  return new NotFound('route_not_found', `No route matches ${method} ${path}.`);
}

/** A `Content-Length` as a number, or null when it is missing or not one. */
function contentLength(value: string | undefined): number | null {
  return value !== undefined && /^\d{1,15}$/.test(value) ? Number(value) : null;
}

/**
 * Files and links (#24), and the local storage driver's signed URLs, which `localFiles` serves
 * (null with a bucket, which serves its own).
 */
export function registerAssetRoutes(
  app: OpenAPIHono<AppEnv>,
  assets: AssetService,
  localFiles: LocalObjectEndpoints | null,
): void {
  app.openapi(requestUpload, async (c) => {
    const { projectId } = c.req.valid('param');
    const ticket = await assets.requestUpload(actorOf(c), projectId, c.req.valid('json'));
    return c.json(toTicket(ticket), 201);
  });

  app.openapi(completeUpload, async (c) => {
    const { projectId, assetId } = c.req.valid('param');
    return c.json(toAsset(await assets.complete(actorOf(c), projectId, assetId)), 200);
  });

  app.openapi(addLink, async (c) => {
    const { projectId } = c.req.valid('param');
    const link = await assets.addLink(actorOf(c), projectId, c.req.valid('json'));
    return c.json(toAsset(link), 201);
  });

  app.openapi(listAssets, async (c) => {
    const { projectId } = c.req.valid('param');
    const page = await assets.list(actorOf(c), projectId, c.req.valid('query'));
    return c.json({ items: page.items.map(toAsset), nextCursor: page.nextCursor }, 200);
  });

  app.openapi(getAsset, async (c) => {
    const { projectId, assetId } = c.req.valid('param');
    return c.json(toAsset(await assets.get(actorOf(c), projectId, assetId)), 200);
  });

  app.openapi(downloadAsset, async (c) => {
    const { projectId, assetId } = c.req.valid('param');
    const download = await assets.download(actorOf(c), projectId, assetId);
    // A signed URL is a credential for a while: nothing keeps it.
    c.header('Cache-Control', 'private, no-store');
    return c.json({ url: download.url, expiresAt: download.expiresAt.toISOString() }, 200);
  });

  app.openapi(deleteAsset, async (c) => {
    const { projectId, assetId } = c.req.valid('param');
    await assets.delete(actorOf(c), projectId, assetId);
    return c.body(null, 204);
  });

  app.openapi(listAttachments, async (c) => {
    const { projectId, taskId } = c.req.valid('param');
    const attached = await assets.attachments(actorOf(c), projectId, taskId);
    return c.json({ items: attached.map(toAsset) }, 200);
  });

  app.openapi(attach, async (c) => {
    const { projectId, taskId, assetId } = c.req.valid('param');
    const attached = await assets.attach(actorOf(c), projectId, taskId, assetId);
    return c.json({ items: attached.map(toAsset) }, 200);
  });

  app.openapi(detach, async (c) => {
    const { projectId, taskId, assetId } = c.req.valid('param');
    await assets.detach(actorOf(c), projectId, taskId, assetId);
    return c.body(null, 204);
  });

  app.openapi(receiveUpload, async (c) => {
    if (localFiles === null) throw noLocalFiles(c.req.method, c.req.path);
    await localFiles.receive(c.req.valid('param').token, {
      contentType: c.req.header('content-type') ?? null,
      contentLength: contentLength(c.req.header('content-length')),
      body: c.req.raw.body,
    });
    return c.body(null, 204);
  });

  app.openapi(serveDownload, async (c) => {
    if (localFiles === null) throw noLocalFiles(c.req.method, c.req.path);
    const object = await localFiles.open(c.req.valid('param').token);
    return c.body(object.body, 200, {
      'Content-Type': object.contentType,
      'Content-Disposition': object.contentDisposition,
      'Content-Length': String(object.size),
      'Cache-Control': 'private, no-store',
    });
  });
}
