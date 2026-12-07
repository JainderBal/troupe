import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import type { ReadinessService } from '../../services/readiness.js';
import { PUBLIC } from '../openapi.js';
import type { AppEnv } from '../types.js';

const HealthSchema = z.object({ status: z.literal('ok') }).openapi('Health');

const ReadinessSchema = z
  .object({
    status: z.enum(['ready', 'not_ready', 'shutting_down']),
    checks: z.array(
      z.object({
        name: z.string().openapi({ example: 'database' }),
        status: z.enum(['ok', 'failing']),
      }),
    ),
  })
  .openapi('Readiness');

const getHealth = createRoute({
  method: 'get',
  path: '/healthz',
  tags: ['Health'],
  security: PUBLIC,
  summary: 'Liveness',
  description: 'Answers 200 while the process can serve requests. It checks no dependencies.',
  responses: {
    200: { description: 'Alive.', content: { 'application/json': { schema: HealthSchema } } },
  },
});

const getReadiness = createRoute({
  method: 'get',
  path: '/readyz',
  tags: ['Health'],
  security: PUBLIC,
  summary: 'Readiness',
  description:
    'Runs every registered dependency check. Answers 503 while a check fails or the server is shutting down.',
  responses: {
    200: {
      description: 'Ready for traffic.',
      content: { 'application/json': { schema: ReadinessSchema } },
    },
    503: {
      description: 'Not ready, or shutting down.',
      content: { 'application/json': { schema: ReadinessSchema } },
    },
  },
});

/** Probes for the hosting platform. They live outside `/api`, so no CORS or rate limits apply. */
export function registerHealthRoutes(app: OpenAPIHono<AppEnv>, readiness: ReadinessService): void {
  app.openapi(getHealth, (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json({ status: 'ok' as const }, 200);
  });

  app.openapi(getReadiness, async (c) => {
    const report = await readiness.report();
    const body = { status: report.status, checks: [...report.checks] };
    c.header('Cache-Control', 'no-store');
    return report.status === 'ready' ? c.json(body, 200) : c.json(body, 503);
  });
}
