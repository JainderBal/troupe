import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import type { MiddlewareHandler } from 'hono';
import { DATA_EXPORT_STATES } from '../../domain/data-exports.js';
import { PRIVACY_REQUEST_KINDS } from '../../domain/privacy-requests.js';
import type { AccountService } from '../../services/account.js';
import type { DataExportService, DataExportView } from '../../services/data-exports.js';
import type { PrivacyOutcome, PrivacyRequestService } from '../../services/privacy-requests.js';
import { actorOf } from '../middleware/authentication.js';
import { PUBLIC } from '../openapi.js';
import { problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';

export const DATA_EXPORTS_PATH = '/api/v1/me/data-exports';
export const PUBLIC_PRIVACY_PATH = '/api/v1/public/privacy/requests';

const DataExportSchema = z
  .object({
    id: z.uuid(),
    state: z.enum(DATA_EXPORT_STATES).openapi({
      description:
        '`pending` while it is made, which takes a few minutes; `ready` to download; `failed` ' +
        'if it could not be made (ask for a new one); `expired` a week after it was ready, just ' +
        'before it is deleted.',
      example: 'ready',
    }),
    bytes: z.int().nullable().openapi({ description: "The archive's size, once ready." }),
    createdAt: z.iso.datetime(),
    readyAt: z.iso.datetime().nullable(),
    expiresAt: z.iso.datetime().nullable().openapi({
      description: 'When it is deleted: a week after it is ready.',
    }),
  })
  .openapi('DataExport', { description: 'An export of everything Troupe keeps about you.' });

const DataExportListSchema = z
  .object({ items: z.array(DataExportSchema) })
  .openapi('DataExportList');

const ExportParamsSchema = z.object({
  exportId: z.string().openapi({ param: { name: 'exportId', in: 'path' } }),
});

const DeleteAccountQuerySchema = z.object({
  deleteMessages: z
    .enum(['true', 'false'])
    .optional()
    .openapi({
      description:
        'Delete every message you wrote too, in every project, each as if you deleted it ' +
        'yourself. Otherwise they stay, shown as written by "Deleted user".',
      example: 'true',
    }),
});

const PrivacyRequestSchema = z
  .object({
    email: z.string().max(320).openapi({ example: 'backer@example.com' }),
    kind: z.enum(PRIVACY_REQUEST_KINDS).openapi({
      description:
        '`export` for a copy of what Troupe keeps under the address, `erase` to remove it.',
      example: 'export',
    }),
  })
  .openapi('PrivacyRequest');

const PrivacyConfirmSchema = z
  .object({
    token: z.string().max(100).openapi({
      description: "The token from the emailed link's fragment.",
    }),
  })
  .openapi('PrivacyConfirm');

const ArchiveRowsSchema = z.array(z.record(z.string(), z.unknown()));

const BackerArchiveSchema = z
  .object({
    format: z.string().openapi({ example: 'troupe-export/1' }),
    exportedAt: z.iso.datetime(),
    about: z.string(),
    email: z.string(),
    pledges: ArchiveRowsSchema.openapi({
      description: 'Each pledge: its project, amount, reward, status and dates.',
    }),
    payments: ArchiveRowsSchema.openapi({
      description: 'Each payment: its project, kind, amount, refunds, status and country.',
    }),
    invitations: ArchiveRowsSchema.openapi({
      description: 'Each invitation sent to the address: its project, status and dates.',
    }),
  })
  .openapi('BackerArchive');

const ErasedSchema = z
  .object({
    pledges: z.int().openapi({
      description: 'Pledges that forgot the address, those still cancellable cancelled first.',
    }),
    payments: z.int().openapi({ description: 'Payments that forgot it.' }),
    invitations: z.int().openapi({ description: 'Invitations to it, deleted.' }),
  })
  .openapi('Erased');

const PrivacyOutcomeSchema = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('export'), archive: BackerArchiveSchema }),
    z.object({ kind: z.literal('erase'), erased: ErasedSchema }),
  ])
  .openapi('PrivacyOutcome');

function iso(at: Date | null): string | null {
  return at?.toISOString() ?? null;
}

function toDataExport({ dataExport, state }: DataExportView): z.infer<typeof DataExportSchema> {
  return {
    id: dataExport.id,
    state,
    bytes: dataExport.bytes,
    createdAt: dataExport.createdAt.toISOString(),
    readyAt: iso(dataExport.readyAt),
    expiresAt: iso(dataExport.expiresAt),
  };
}

function toOutcome(outcome: PrivacyOutcome): z.infer<typeof PrivacyOutcomeSchema> {
  return outcome.kind === 'export'
    ? { kind: 'export', archive: outcome.archive }
    : { kind: 'erase', erased: { ...outcome.erased } };
}

const requestExport = createRoute({
  method: 'post',
  path: DATA_EXPORTS_PATH,
  tags: ['Account'],
  summary: 'Ask for an export of your data',
  description:
    'Starts an export of everything Troupe keeps about you: profile and settings, projects, ' +
    'applications, the messages you wrote, your tasks, the work you handed in, settle-ups, ' +
    'shared costs you paid, earnings, transfers, credits, agent tokens (never their secrets) ' +
    'and your security log. It is made in a few minutes; Troupe emails you when it is ready, ' +
    'and it is deleted a week later. One at a time (409 `data_export_in_progress`). Only in the ' +
    'web app: never through Claude Code (403 `agent_not_allowed`). It shows in your security log.',
  responses: {
    202: {
      description: 'The export, being made.',
      content: { 'application/json': { schema: DataExportSchema } },
    },
    ...problemResponses(401, 403, 409, 429, 502),
  },
});

const listExports = createRoute({
  method: 'get',
  path: DATA_EXPORTS_PATH,
  tags: ['Account'],
  summary: 'List your data exports',
  description: 'Your exports from the last week, newest first, and whether each is ready.',
  responses: {
    200: {
      description: 'Your exports.',
      content: { 'application/json': { schema: DataExportListSchema } },
    },
    ...problemResponses(401, 403, 429, 502),
  },
});

const downloadExport = createRoute({
  method: 'get',
  path: `${DATA_EXPORTS_PATH}/{exportId}/download`,
  tags: ['Account'],
  summary: 'Download a data export',
  description:
    'The archive, one JSON document (format `troupe-export/1`), as an attachment that no cache ' +
    'keeps. 409 `data_export_not_ready` while it is made, `data_export_failed` if it could not ' +
    'be; 410 `data_export_expired` after its week. Anyone else gets 404.',
  request: { params: ExportParamsSchema },
  responses: {
    200: {
      description: 'The archive.',
      content: { 'application/json': { schema: z.record(z.string(), z.unknown()) } },
    },
    ...problemResponses(401, 403, 404, 409, 410, 429, 502),
  },
});

const deleteAccount = createRoute({
  method: 'delete',
  path: '/api/v1/me',
  tags: ['Account'],
  summary: 'Delete your account',
  description:
    'Deletes your account at once: your profile is anonymized, you leave every project (an ' +
    'owner hands it to the member who joined first), shared costs not yet released are ' +
    'cancelled and what was paid for them given back, your open applications are withdrawn and ' +
    'their files deleted, and your tokens, credits, exports and security log go. Then Troupe ' +
    'deletes you in Clerk, so you can never sign in again. Money records stay, anonymized, as ' +
    'the books must. Only in the web app (403 `agent_not_allowed`). It cannot be undone.',
  request: { query: DeleteAccountQuerySchema },
  responses: {
    204: { description: 'The account is deleted.' },
    ...problemResponses(400, 401, 403, 429, 502),
  },
});

const requestPrivacy = createRoute({
  method: 'post',
  path: PUBLIC_PRIVACY_PATH,
  tags: ['Privacy'],
  summary: 'Ask for your data, or its erasure, by email',
  description:
    'For backers, buyers and people invited by address, who have no account: Troupe emails a ' +
    'link, valid for a day, that confirms the request. The answer is the same whether or not ' +
    'Troupe keeps anything under the address. 503 `privacy_requests_unavailable` while Troupe ' +
    'sends no email.',
  security: PUBLIC,
  request: {
    body: { required: true, content: { 'application/json': { schema: PrivacyRequestSchema } } },
  },
  responses: {
    202: { description: 'If the address is valid, the email is on its way.' },
    ...problemResponses(400, 422, 429, 503),
  },
});

const confirmPrivacy = createRoute({
  method: 'post',
  path: `${PUBLIC_PRIVACY_PATH}/confirm`,
  tags: ['Privacy'],
  summary: 'Confirm a request by email',
  description:
    'Runs the request the emailed link confirms, once: an export answers with what Troupe keeps ' +
    'under the address; an erasure cancels each pledge that can still be cancelled and removes ' +
    'the address from pledges, payments and invitations. Amounts and dates stay in the books. ' +
    'A link unknown, used or past its day is 404 `privacy_request_not_found`. The token travels ' +
    'in the body, never in a URL that could be logged, and no cache keeps the answer.',
  security: PUBLIC,
  request: {
    body: { required: true, content: { 'application/json': { schema: PrivacyConfirmSchema } } },
  },
  responses: {
    200: {
      description: 'What the request did.',
      content: { 'application/json': { schema: PrivacyOutcomeSchema } },
    },
    ...problemResponses(400, 404, 429),
  },
});

/**
 * Privacy (#58): exports of one's own data, deleting one's account, and requests by email from
 * people with no account.
 *
 * @param exportLimit counts each person's requests for an export
 * @param privacyLimit counts requests by email and their confirmations, per address
 */
export function registerPrivacyRoutes(
  app: OpenAPIHono<AppEnv>,
  services: {
    readonly dataExports: DataExportService;
    readonly account: AccountService;
    readonly privacyRequests: PrivacyRequestService;
  },
  exportLimit: MiddlewareHandler<AppEnv>,
  privacyLimit: MiddlewareHandler<AppEnv>,
): void {
  const { dataExports, account, privacyRequests } = services;
  // Only asking for one counts: listing them doesn't.
  const asking: MiddlewareHandler<AppEnv> = async (c, next) =>
    c.req.method === 'POST' ? exportLimit(c, next) : next();
  app.use(DATA_EXPORTS_PATH, asking);
  // Hono's wildcard matches the bare path too: this counts asking and confirming.
  app.use(`${PUBLIC_PRIVACY_PATH}/*`, privacyLimit);

  app.openapi(requestExport, async (c) => {
    return c.json(toDataExport(await dataExports.request(actorOf(c))), 202);
  });

  app.openapi(listExports, async (c) => {
    const items = await dataExports.list(actorOf(c));
    return c.json({ items: items.map(toDataExport) }, 200);
  });

  app.openapi(downloadExport, async (c) => {
    const { archive, filename } = await dataExports.download(
      actorOf(c),
      c.req.valid('param').exportId,
    );
    // Stored as compact JSON, so parsing and writing it again gives the same bytes.
    return c.json(JSON.parse(archive) as Record<string, unknown>, 200, {
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'private, no-store',
    });
  });

  app.openapi(deleteAccount, async (c) => {
    const { deleteMessages } = c.req.valid('query');
    await account.delete(actorOf(c), { deleteMessages: deleteMessages === 'true' });
    return c.body(null, 204);
  });

  app.openapi(requestPrivacy, async (c) => {
    await privacyRequests.request(c.req.valid('json'));
    c.header('Cache-Control', 'no-store');
    return c.body(null, 202);
  });

  app.openapi(confirmPrivacy, async (c) => {
    const outcome = await privacyRequests.confirm(c.req.valid('json').token);
    // Someone's personal data: never kept, by a cache or by idempotent replays.
    c.header('Cache-Control', 'no-store');
    return c.json(toOutcome(outcome), 200);
  });
}
