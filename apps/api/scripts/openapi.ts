/**
 * Writes (or, with --check, verifies) the committed API contract:
 *   - apps/api/openapi.json            the OpenAPI 3.1 document
 *   - packages/client/src/schema.d.ts  types generated from it with openapi-typescript
 *
 * Usage: node --run gen            (write both files)
 *        node --run openapi:check  (fail if either file is stale; runs in verify and CI)
 */
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import openapiTS, { astToString } from 'openapi-typescript';
import { createApp } from '../src/http/app.js';
import { openApiDocument } from '../src/http/openapi.js';
import { MemoryRateLimitStore } from '../src/infra/memory-rate-limit-store.js';
import { FixedClock } from '../src/testing/fixed-clock.js';
import { silentLogger } from '../src/testing/memory-logger.js';
import { SequentialIds } from '../src/testing/sequential-ids.js';

const specPath = fileURLToPath(new URL('../openapi.json', import.meta.url));
const clientPath = fileURLToPath(
  new URL('../../../packages/client/src/schema.d.ts', import.meta.url),
);

const HEADER = `/**
 * Generated from apps/api/openapi.json by \`node --run gen\` in apps/api. Do not edit by hand.
 */

`;

async function render(): Promise<{ spec: string; client: string }> {
  // The document only depends on the registered routes, not on runtime settings.
  const app = createApp({
    clock: new FixedClock(),
    ids: new SequentialIds(),
    logger: silentLogger,
    rateLimitStore: new MemoryRateLimitStore(),
    settings: {
      webOrigins: [],
      bodyLimitBytes: 1_000_000,
      trustProxy: false,
      rateLimit: { limit: 1_000, windowMs: 60_000 },
    },
  });
  const document = openApiDocument(app);
  const spec = `${JSON.stringify(document, null, 2)}\n`;
  const ast = await openapiTS(JSON.parse(spec) as Parameters<typeof openapiTS>[0]);
  return { spec, client: HEADER + astToString(ast) };
}

async function readOrEmpty(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return '';
  }
}

const { spec, client } = await render();
if (process.argv.includes('--check')) {
  const stale: string[] = [];
  for (const [path, expected] of [
    [specPath, spec],
    [clientPath, client],
  ] as const) {
    if ((await readOrEmpty(path)) !== expected) stale.push(path);
  }
  if (stale.length > 0) {
    process.stderr.write(
      `The API contract is stale. Run \`node --run gen\` in apps/api and commit:\n${stale.join('\n')}\n`,
    );
    process.exit(1);
  }
  process.stdout.write('OpenAPI spec and generated client are up to date.\n');
} else {
  await writeFile(specPath, spec);
  await writeFile(clientPath, client);
  process.stdout.write(`Wrote ${specPath}\nWrote ${clientPath}\n`);
}
