import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import { EMAIL_SOURCES, EMAIL_STATUSES } from '../../domain/email.js';
import type { EmailService } from '../../services/email/email-service.js';
import { PUBLIC } from '../openapi.js';
import { problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';

type MailboxEntry = Awaited<ReturnType<EmailService['mailbox']>>[number];

const MailboxEmailSchema = z
  .object({
    id: z.uuid(),
    template: z.string().openapi({ example: 'invitation' }),
    source: z.enum(EMAIL_SOURCES),
    status: z.enum(EMAIL_STATUSES),
    to: z.string().nullable().openapi({ example: 'ada@example.com' }),
    subject: z.string().nullable(),
    text: z.string().nullable(),
    html: z.string().nullable(),
    provider: z.string().nullable().openapi({ example: 'console' }),
    providerMessageId: z.string().nullable(),
    error: z.string().nullable(),
    createdAt: z.iso.datetime(),
    finishedAt: z.iso.datetime().nullable(),
  })
  .openapi('MailboxEmail', {
    description: 'An email Troupe queued, with its content while it is kept.',
  });

const MailboxSchema = z.object({ emails: z.array(MailboxEmailSchema) }).openapi('Mailbox');

const DEVELOPMENT_ONLY = 'Development only: the route does not exist in production.';

const getMailbox = createRoute({
  method: 'get',
  path: '/api/dev/mailbox',
  tags: ['Development'],
  security: PUBLIC,
  summary: 'Read captured emails',
  description: `The 100 newest emails, newest first, with their content. ${DEVELOPMENT_ONLY}`,
  responses: {
    200: {
      description: 'The newest emails.',
      content: { 'application/json': { schema: MailboxSchema } },
    },
    ...problemResponses(429),
  },
});

const clearMailbox = createRoute({
  method: 'delete',
  path: '/api/dev/mailbox',
  tags: ['Development'],
  security: PUBLIC,
  summary: 'Delete captured emails',
  description: `Deletes every stored email. ${DEVELOPMENT_ONLY}`,
  responses: {
    204: { description: 'The mailbox is empty.' },
    ...problemResponses(429),
  },
});

/** The local mailbox: what Troupe would have sent, readable without an email provider. */
export function registerDevMailboxRoutes(app: OpenAPIHono<AppEnv>, email: EmailService): void {
  app.openapi(getMailbox, async (c) => {
    const emails = await email.mailbox();
    return c.json({ emails: emails.map(toMailboxEmail) }, 200);
  });
  app.openapi(clearMailbox, async (c) => {
    await email.clearMailbox();
    return c.body(null, 204);
  });
}

function toMailboxEmail(email: MailboxEntry): z.infer<typeof MailboxEmailSchema> {
  return {
    id: email.id,
    template: email.template,
    source: email.source,
    status: email.status,
    to: email.to,
    subject: email.subject,
    text: email.text,
    html: email.html,
    provider: email.provider,
    providerMessageId: email.providerMessageId,
    error: email.error,
    createdAt: email.createdAt.toISOString(),
    finishedAt: email.finishedAt?.toISOString() ?? null,
  };
}
