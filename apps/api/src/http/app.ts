import { OpenAPIHono } from '@hono/zod-openapi';
import { Scalar } from '@scalar/hono-api-reference';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { secureHeaders } from 'hono/secure-headers';
import {
  errorHandler,
  fieldErrorsFromZod,
  invalidRequest,
  notFoundHandler,
  payloadTooLarge,
} from './errors.js';
import { IDEMPOTENCY_KEY_HEADER, idempotency, REPLAYED_HEADER } from './middleware/idempotency.js';
import { callerKey, clientAddress, rateLimit } from './middleware/rate-limit.js';
import { requestContext } from './middleware/request-context.js';
import { DOCS_PATH, OPENAPI_PATH, openApiConfig } from './openapi.js';
import { registerDevMailboxRoutes } from './routes/dev-mailbox.js';
import { registerHealthRoutes } from './routes/health.js';
import { registerMetaRoutes } from './routes/meta.js';
import { ProblemSchema } from './schemas.js';
import type { AppEnv, HttpDeps } from './types.js';

/**
 * Builds the Hono application: middleware, routes, OpenAPI document and error mapping. It has no
 * side effects (no listening socket), so tests call `app.request()` directly.
 */
export function createApp(deps: HttpDeps): OpenAPIHono<AppEnv> {
  const { settings } = deps;
  const app = new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      if (!result.success) {
        return invalidRequest(c, fieldErrorsFromZod(result.error, result.target));
      }
      return undefined;
    },
  });

  app.use('*', requestContext(deps));
  app.use(
    '*',
    secureHeaders({
      // API responses are read cross-origin by the web app; CORS decides who may read them.
      crossOriginResourcePolicy: 'cross-origin',
      xFrameOptions: 'DENY',
    }),
  );
  app.use(
    '/api/*',
    cors({
      origin: (origin) => (settings.webOrigins.includes(origin) ? origin : null),
      credentials: true,
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: [
        'Authorization',
        'Content-Type',
        'If-Match',
        IDEMPOTENCY_KEY_HEADER,
        'X-Request-Id',
      ],
      exposeHeaders: [
        'ETag',
        REPLAYED_HEADER,
        'Retry-After',
        'X-Request-Id',
        'RateLimit-Limit',
        'RateLimit-Remaining',
        'RateLimit-Reset',
      ],
      maxAge: 600,
    }),
  );
  app.use(
    '/api/*',
    bodyLimit({
      maxSize: settings.bodyLimitBytes,
      onError: (c) => payloadTooLarge(c, settings.bodyLimitBytes),
    }),
  );
  app.use(
    '/api/*',
    rateLimit(deps.rateLimitStore, deps.clock, {
      name: 'global',
      limit: settings.rateLimit.limit,
      windowMs: settings.rateLimit.windowMs,
      key: (c) =>
        c.req.method === 'OPTIONS' ? null : `ip:${clientAddress(c, settings.trustProxy)}`,
    }),
  );
  // Authentication (#10) identifies the caller before this, so keys belong to the user.
  app.use(
    '/api/*',
    idempotency(deps.idempotencyStore, deps.clock, deps.ids, {
      ...settings.idempotency,
      scope: (c) => callerKey(c, settings.trustProxy),
    }),
  );

  app.openAPIRegistry.register('Problem', ProblemSchema);
  registerHealthRoutes(app, deps.readiness);
  registerMetaRoutes(app);
  if (settings.devRoutes) registerDevMailboxRoutes(app, deps.email);

  app.doc31(OPENAPI_PATH, openApiConfig);
  app.get(DOCS_PATH, Scalar({ url: OPENAPI_PATH, pageTitle: 'Troupe API' }));

  app.notFound(notFoundHandler());
  app.onError(errorHandler(deps.logger));
  return app;
}
