import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { CONFIG_VARIABLES, loadConfig } from '../src/config/env.js';

/** The repository root, where Render reads `render.yaml` and the Dockerfile. */
const ROOT = new URL('../../../', import.meta.url);

/** One entry of a service's `envVars` (render.com/docs/blueprint-spec). */
interface EnvVar {
  readonly key: string;
  readonly value?: unknown;
  readonly sync?: unknown;
  readonly generateValue?: unknown;
}

interface Service {
  readonly type: string;
  readonly envVars: readonly EnvVar[];
}

const blueprint = parse(readFileSync(new URL('render.yaml', ROOT), 'utf8')) as {
  services: readonly Service[];
};
const envVars = blueprint.services.flatMap((service) => service.envVars);
const example = readFileSync(new URL('.env.example', ROOT), 'utf8');

/** Settings written in the Blueprint itself. Nothing secret may ever join them. */
const SETTINGS = ['NODE_ENV', 'RUN_WORKER', 'TRUST_PROXY', 'EMAIL_MODE', 'STORAGE_DRIVER'];

/**
 * What the operator pastes into Render's Dashboard, and the pepper Render generates, made up for
 * this run: no value is real, and each secret is new every time.
 */
function deploymentValues(): Record<string, string> {
  const instance = randomUUID().replaceAll('-', '');
  return {
    DATABASE_URL:
      'postgresql://troupe@ep-fixture-pooler.db.troupe-fixture.dev/troupe?sslmode=require',
    DATABASE_URL_DIRECT:
      'postgresql://troupe@ep-fixture.db.troupe-fixture.dev/troupe?sslmode=require',
    WEB_ORIGIN: 'https://web.troupe-fixture.dev',
    PUBLIC_API_URL: 'https://api.troupe-fixture.dev',
    CLERK_SECRET_KEY: `sk_test_${instance}`,
    CLERK_PUBLISHABLE_KEY: `pk_test_${instance}`,
    CLERK_WEBHOOK_SIGNING_SECRET: `whsec_${randomBytes(24).toString('base64')}`,
    // As Render generates it: a base64-encoded 256-bit value.
    AGENT_TOKEN_PEPPER: randomBytes(32).toString('base64'),
  };
}

describe('Render Blueprint', () => {
  it('runs the API image as one free web service, ready on /readyz, deployed once CI passes', () => {
    expect(blueprint.services).toEqual([
      expect.objectContaining({
        type: 'web',
        runtime: 'docker',
        plan: 'free',
        dockerfilePath: './Dockerfile',
        dockerContext: '.',
        healthCheckPath: '/readyz',
        autoDeployTrigger: 'checksPass',
      }),
    ]);
  });

  it('sets only variables the API reads and .env.example documents, each once', () => {
    const keys = envVars.map((entry) => entry.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) {
      expect(CONFIG_VARIABLES, `${key} is not read by the API`).toContain(key);
      expect(example, `${key} is missing from .env.example`).toMatch(
        new RegExp(`^#? ?${key}=`, 'm'),
      );
    }
  });

  it('writes down settings only: each secret is asked for in the Dashboard or generated', () => {
    for (const entry of envVars) {
      const ways = [
        typeof entry.value === 'string',
        entry.sync === false,
        entry.generateValue === true,
      ].filter(Boolean);
      expect(ways, `${entry.key} needs exactly one of value, sync: false or generateValue`).toEqual(
        [true],
      );
      expect(Object.keys(entry).length, `${entry.key} has an unknown field`).toBe(2);
    }
    expect(envVars.filter((entry) => entry.value !== undefined).map((entry) => entry.key)).toEqual(
      SETTINGS,
    );
    expect(envVars.find((entry) => entry.key === 'AGENT_TOKEN_PEPPER')).toEqual({
      key: 'AGENT_TOKEN_PEPPER',
      generateValue: true,
    });
  });

  it('starts in production once the Dashboard values are in, with email and uploads off', () => {
    const settings = Object.fromEntries(
      envVars.flatMap((entry) =>
        typeof entry.value === 'string' ? [[entry.key, entry.value]] : [],
      ),
    );
    const values = deploymentValues();
    expect(Object.keys(values).sort()).toEqual(
      envVars
        .filter((entry) => entry.value === undefined)
        .map((entry) => entry.key)
        .sort(),
    );

    const config = loadConfig({ ...settings, ...values });
    expect(config).toMatchObject({
      env: 'production',
      logLevel: 'info',
      runWorker: true,
      http: { trustedProxies: 1, publicApiUrl: 'https://api.troupe-fixture.dev' },
      data: { driver: 'postgres' },
      auth: { mode: 'clerk', jwtKey: null },
      email: { mode: 'disabled', resendApiKey: null },
      storage: { driver: 'none' },
      stripe: null,
      anthropic: null,
    });
  });
});
