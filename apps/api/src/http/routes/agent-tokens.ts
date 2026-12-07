import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import {
  ENDED_TOKEN_RETENTION_MS,
  MAX_AGENT_TOKENS,
  MAX_TOKEN_DAYS,
  MAX_TOKEN_NAME_LENGTH,
  shownPrefix,
} from '../../domain/agent-tokens.js';
import type { AgentTokenService, AgentTokenView } from '../../services/agent-tokens.js';
import { actorOf } from '../middleware/authentication.js';
import { problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';

const RETENTION_DAYS = ENDED_TOKEN_RETENTION_MS / (24 * 60 * 60_000);

const PERSON_ONLY =
  'Yours only, and you only: no Claude Code can make, list or revoke tokens (403 ' +
  '`agent_not_allowed`).';

const AgentTokenSchema = z
  .object({
    id: z.uuid(),
    name: z.string().openapi({ example: 'Studio MacBook' }),
    prefix: z.string().openapi({
      example: 'trp_k7mq2xwd',
      description: 'How the token starts, to tell it apart. Never its secret.',
    }),
    project: z
      .object({ id: z.uuid(), title: z.string() })
      .nullable()
      .openapi({
        description:
          'The one project it reaches, by its title now; null when it reaches every project you ' +
          'are in.',
      }),
    status: z.enum(['active', 'expired']).openapi({
      description: `\`expired\` ones are listed until ${RETENTION_DAYS} days after, then deleted.`,
    }),
    createdAt: z.iso.datetime(),
    expiresAt: z.iso
      .datetime()
      .nullable()
      .openapi({ description: 'When it stops working; null when it does not expire.' }),
    lastUsedAt: z.iso.datetime().nullable().openapi({
      description: 'When your Claude Code last used it, to the minute; null before it has.',
    }),
  })
  .openapi('AgentToken', {
    description: 'A personal token with which your own Claude Code calls Troupe, at `/mcp`.',
  });

const IssuedAgentTokenSchema = z
  .object({
    token: AgentTokenSchema,
    secret: z.string().openapi({
      description:
        'The whole token, `trp_` and 41 more characters, shown this once: Troupe keeps only a ' +
        'hash of it. Give it to Claude Code with `claude mcp add`.',
    }),
  })
  .openapi('IssuedAgentToken');

const AgentTokenListSchema = z
  .object({ items: z.array(AgentTokenSchema) })
  .openapi('AgentTokenList');

const NewAgentTokenSchema = z
  .strictObject({
    name: z.string().openapi({
      example: 'Studio MacBook',
      description: `What you call it, such as the computer it is for: 1 to ${MAX_TOKEN_NAME_LENGTH} characters.`,
    }),
    projectId: z
      .uuid()
      .nullable()
      .optional()
      .openapi({
        description:
          'The one project it may reach, among yours (404 `project_not_found` for another). Left ' +
          'out, it reaches every project you are in, now and later.',
      }),
    expiresInDays: z
      .number()
      .int()
      .nullable()
      .optional()
      .openapi({
        example: 90,
        description: `Days until it stops working, 1 to ${MAX_TOKEN_DAYS}. Left out, it does not expire.`,
      }),
  })
  .openapi('NewAgentToken');

const TokenParamsSchema = z.object({
  tokenId: z.uuid().openapi({ param: { name: 'tokenId', in: 'path' } }),
});

const createToken = createRoute({
  method: 'post',
  path: '/api/v1/me/tokens',
  tags: ['Agent tokens'],
  summary: 'Make a token for your Claude Code',
  description:
    'Its secret is in this response only, which is `Cache-Control: no-store`: a retry with the ' +
    'same `Idempotency-Key` gets 409 `idempotency_response_not_kept`, not the secret again. ' +
    `You can have ${MAX_AGENT_TOKENS} that work at a time (409 \`too_many_tokens\`). A name or ` +
    `lifetime out of bounds is 422 \`token_invalid\`. ${PERSON_ONLY}`,
  request: {
    body: { required: true, content: { 'application/json': { schema: NewAgentTokenSchema } } },
  },
  responses: {
    201: {
      description: 'The token, with its secret this once.',
      content: { 'application/json': { schema: IssuedAgentTokenSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 409, 422, 429, 502),
  },
});

const listTokens = createRoute({
  method: 'get',
  path: '/api/v1/me/tokens',
  tags: ['Agent tokens'],
  summary: 'Your tokens',
  description:
    'Newest first: those that work, and those that expired lately. Revoked ones are gone. ' +
    PERSON_ONLY,
  responses: {
    200: {
      description: 'Every token you have.',
      content: { 'application/json': { schema: AgentTokenListSchema } },
    },
    ...problemResponses(401, 403, 429, 502),
  },
});

const revokeToken = createRoute({
  method: 'delete',
  path: '/api/v1/me/tokens/{tokenId}',
  tags: ['Agent tokens'],
  summary: 'Revoke a token',
  description:
    "The next call with it is refused, with 401 `agent_token_revoked`. Someone else's, or one " +
    `revoked already, is 404 \`token_not_found\`. ${PERSON_ONLY}`,
  request: { params: TokenParamsSchema },
  responses: {
    204: { description: 'It no longer works.' },
    ...problemResponses(400, 401, 403, 404, 429, 502),
  },
});

function toAgentToken({
  token,
  status,
  project,
}: AgentTokenView): z.infer<typeof AgentTokenSchema> {
  return {
    id: token.id,
    name: token.name,
    prefix: shownPrefix(token),
    project,
    status,
    createdAt: token.createdAt.toISOString(),
    expiresAt: token.expiresAt?.toISOString() ?? null,
    lastUsedAt: token.lastUsedAt?.toISOString() ?? null,
  };
}

export function registerAgentTokenRoutes(
  app: OpenAPIHono<AppEnv>,
  agentTokens: AgentTokenService,
): void {
  app.openapi(createToken, async (c) => {
    const issued = await agentTokens.create(actorOf(c), c.req.valid('json'));
    // Kept by no cache, and by no idempotency store either.
    c.header('Cache-Control', 'no-store');
    return c.json({ token: toAgentToken(issued), secret: issued.secret }, 201);
  });

  app.openapi(listTokens, async (c) => {
    return c.json({ items: (await agentTokens.list(actorOf(c))).map(toAgentToken) }, 200);
  });

  app.openapi(revokeToken, async (c) => {
    await agentTokens.revoke(actorOf(c), c.req.valid('param').tokenId);
    return c.body(null, 204);
  });
}
