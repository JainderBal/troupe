import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { describe, expect, it } from 'vitest';
import { CONFIG_VARIABLES, ConfigError, loadConfig } from './env.js';
import { Secret } from './secret.js';

const PRODUCTION: Readonly<Record<string, string>> = {
  NODE_ENV: 'production',
  WEB_ORIGIN: 'https://app.troupe-fixture.dev',
  PUBLIC_API_URL: 'https://api.troupe-fixture.dev/',
  TRUST_PROXY: 'true',
  DATABASE_URL: 'postgres://troupe@db.internal:5432/troupe',
  CLERK_SECRET_KEY: 'sk_test_123',
  CLERK_PUBLISHABLE_KEY: 'pk_test_123',
  // Made for this test run, like every secret in tests.
  CLERK_WEBHOOK_SIGNING_SECRET: `whsec_${randomBytes(24).toString('base64')}`,
  AGENT_TOKEN_PEPPER: randomBytes(32).toString('base64url'),
  EMAIL_FROM: 'Troupe <hello@troupe-fixture.dev>',
  RESEND_API_KEY: 're_123',
  S3_ENDPOINT: 'https://storage.troupe-fixture.dev',
  S3_BUCKET: 'troupe-uploads',
  S3_ACCESS_KEY_ID: 'key-id',
  S3_SECRET_ACCESS_KEY: 'key-secret',
};

function problemsOf(env: Readonly<Record<string, string | undefined>>) {
  try {
    loadConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) return error.problems;
    throw error;
  }
  return [];
}

function without(env: Readonly<Record<string, string>>, ...names: string[]) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !names.includes(name)));
}

describe('loadConfig', () => {
  it('uses safe development defaults', () => {
    const config = loadConfig({});
    expect(config).toEqual({
      env: 'development',
      port: 4000,
      logLevel: 'debug',
      http: {
        webOrigins: ['http://localhost:5173'],
        publicApiUrl: 'http://localhost:4000',
        trustedProxies: 0,
        bodyLimitBytes: 1_048_576,
        requestTimeoutMs: 30_000,
        rateLimitPerMinute: 300,
        agentRateLimitPerMinute: 120,
        shutdownTimeoutMs: 10_000,
      },
      data: { driver: 'memory' },
      auth: { mode: 'dev' },
      email: { mode: 'log', from: 'Troupe <no-reply@troupe.localhost>', resendApiKey: null },
      storage: { driver: 'local', dir: '.data/uploads' },
      agentTokens: { pepper: null },
      stripe: null,
      anthropic: null,
      telemetry: null,
      ops: { sentryDsn: null, email: null },
      costs: { maxCents: 1_000_000 },
      runWorker: false,
    });
  });

  it('defaults the log level by environment', () => {
    expect(loadConfig({ NODE_ENV: 'test' }).logLevel).toBe('silent');
    expect(loadConfig({ ...PRODUCTION }).logLevel).toBe('info');
    expect(loadConfig({ LOG_LEVEL: 'warn' }).logLevel).toBe('warn');
  });

  it('treats blank values as unset', () => {
    const config = loadConfig({ PORT: '', STRIPE_SECRET_KEY: '   ', NODE_ENV: ' test ' });
    expect(config.port).toBe(4000);
    expect(config.stripe).toBeNull();
    expect(config.env).toBe('test');
  });

  it('accepts a complete production configuration', () => {
    const config = loadConfig(PRODUCTION);
    expect(config.env).toBe('production');
    expect(config.http).toMatchObject({
      webOrigins: ['https://app.troupe-fixture.dev'],
      publicApiUrl: 'https://api.troupe-fixture.dev',
      trustedProxies: 1,
    });
    expect(config.data.driver).toBe('postgres');
    if (config.data.driver === 'postgres') {
      expect(config.data.url.reveal()).toBe(PRODUCTION.DATABASE_URL);
      expect(config.data.directUrl.reveal()).toBe(PRODUCTION.DATABASE_URL);
    }
    expect(config.auth.mode).toBe('clerk');
    if (config.auth.mode === 'clerk') {
      expect(config.auth.secretKey.reveal()).toBe('sk_test_123');
      expect(config.auth.publishableKey).toBe('pk_test_123');
      expect(config.auth.jwtKey).toBeNull();
      expect(config.auth.webhookSigningSecret?.reveal()).toBe(
        PRODUCTION.CLERK_WEBHOOK_SIGNING_SECRET,
      );
    }
    expect(config.email.mode).toBe('resend');
    expect(config.email.from).toBe('Troupe <hello@troupe-fixture.dev>');
    expect(config.email.resendApiKey?.reveal()).toBe('re_123');
    expect(config.agentTokens.pepper?.reveal()).toBe(PRODUCTION.AGENT_TOKEN_PEPPER);
    expect(config.storage).toMatchObject({
      driver: 's3',
      endpoint: 'https://storage.troupe-fixture.dev',
      region: 'auto',
      bucket: 'troupe-uploads',
      accessKeyId: 'key-id',
      forcePathStyle: false,
    });
    if (config.storage.driver === 's3') {
      expect(config.storage.secretAccessKey.reveal()).toBe('key-secret');
    }
  });

  it("reads Clerk's JWT public key, on several lines or on one with \\n", () => {
    // Made for this test run: no key material lives in the repository.
    const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    for (const value of [pem, pem.trim().replaceAll('\n', '\\n')]) {
      const config = loadConfig({ ...PRODUCTION, CLERK_JWT_KEY: value });
      expect(config.auth.mode === 'clerk' ? config.auth.jwtKey : undefined).toBe(pem);
    }
  });

  it('reads the most one shared cost may be (#42)', () => {
    expect(loadConfig({ COST_MAX_CENTS: '250000' }).costs).toEqual({ maxCents: 250_000 });
  });

  it('reads the optional integrations when they are set', () => {
    const config = loadConfig({
      ...PRODUCTION,
      DATABASE_URL_DIRECT: 'postgresql://troupe@db-direct.internal:5432/troupe',
      CLERK_WEBHOOK_SIGNING_SECRET: 'whsec_1',
      STRIPE_SECRET_KEY: 'sk_test_123',
      STRIPE_WEBHOOK_SECRET: 'whsec_2',
      STRIPE_CONNECT_WEBHOOK_SECRET: 'whsec_3',
      ANTHROPIC_API_KEY: 'sk-ant-123',
      ANTHROPIC_MODEL: 'claude-sonnet-5-5',
      S3_REGION: 'us-east-1',
      S3_FORCE_PATH_STYLE: 'yes',
      RUN_WORKER: 'true',
    });
    if (config.data.driver === 'postgres') {
      expect(config.data.directUrl.reveal()).toContain('db-direct.internal');
    }
    if (config.auth.mode === 'clerk') {
      expect(config.auth.webhookSigningSecret?.reveal()).toBe('whsec_1');
    }
    expect(config.stripe?.secretKey.reveal()).toBe('sk_test_123');
    expect(config.stripe?.webhookSecret?.reveal()).toBe('whsec_2');
    expect(config.stripe?.connectWebhookSecret?.reveal()).toBe('whsec_3');
    expect(config.anthropic?.apiKey.reveal()).toBe('sk-ant-123');
    expect(config.anthropic?.model).toBe('claude-sonnet-5-5');
    expect(config.storage).toMatchObject({ region: 'us-east-1', forcePathStyle: true });
    expect(config.runWorker).toBe(true);
  });

  it('reads where traces, errors and alerts go (#59)', () => {
    const headers = `Authorization=Basic%20${'a'.repeat(12)}, x-scope=troupe`;
    const config = loadConfig({
      ...PRODUCTION,
      OTEL_EXPORTER_OTLP_ENDPOINT: 'https://otlp.troupe-fixture.dev/',
      OTEL_EXPORTER_OTLP_HEADERS: headers,
      SENTRY_DSN: 'https://public@o1.ingest.sentry.io/42',
      OPS_EMAIL: 'ops@troupe-fixture.dev',
    });
    expect(config.telemetry?.endpoint).toBe('https://otlp.troupe-fixture.dev');
    expect(config.telemetry?.headers?.reveal()).toBe(headers);
    expect(config.ops.sentryDsn?.reveal()).toBe('https://public@o1.ingest.sentry.io/42');
    expect(config.ops.email).toBe('ops@troupe-fixture.dev');
    expect(loadConfig({ OTEL_EXPORTER_OTLP_ENDPOINT: 'http://localhost:4318' }).telemetry).toEqual({
      endpoint: 'http://localhost:4318',
      headers: null,
    });
  });

  it.each([
    ['OTEL_EXPORTER_OTLP_ENDPOINT', 'otlp.troupe-fixture.dev', /http\(s\) URL/],
    ['OTEL_EXPORTER_OTLP_HEADERS', 'Authorization Basic abc', /key=value pairs/],
    ['OTEL_EXPORTER_OTLP_HEADERS', 'a=1,,b=2', /key=value pairs/],
    ['SENTRY_DSN', 'https://o1.ingest.sentry.io/42', /Sentry DSN/],
    ['SENTRY_DSN', 'https://public:x@o1.ingest.sentry.io/42', /Sentry DSN/],
    ['SENTRY_DSN', 'https://public@o1.ingest.sentry.io/project', /Sentry DSN/],
    ['OPS_EMAIL', 'ops at troupe', /email address/],
  ])('refuses %s=%s (#59)', (variable, value, message) => {
    expect(problemsOf({ [variable]: value })).toEqual([
      { variable, message: expect.stringMatching(message) as string },
    ]);
  });

  it('picks drivers from the variables that are set', () => {
    const config = loadConfig({
      DATABASE_URL: 'postgres://localhost/troupe',
      S3_BUCKET: 'dev-bucket',
      S3_ACCESS_KEY_ID: 'id',
      S3_SECRET_ACCESS_KEY: 'secret',
    });
    expect(config.data.driver).toBe('postgres');
    expect(config.storage.driver).toBe('s3');
    expect(loadConfig({ DATA_DRIVER: 'memory', DATABASE_URL: 'postgres://x/y' }).data.driver).toBe(
      'memory',
    );
  });

  it('normalizes web origins and the public API URL', () => {
    const config = loadConfig({
      WEB_ORIGIN: 'https://App.Troupe-Fixture.dev/ , http://localhost:5173',
      PUBLIC_API_URL: 'http://localhost:4000///',
    });
    expect(config.http.webOrigins).toEqual([
      'https://app.troupe-fixture.dev',
      'http://localhost:5173',
    ]);
    expect(config.http.publicApiUrl).toBe('http://localhost:4000');
  });

  it.each([
    ['AUTH_MODE', { AUTH_MODE: 'dev' }, /dev is refused in production/],
    ['DATA_DRIVER', { DATA_DRIVER: 'memory' }, /memory is refused in production/],
    ['STORAGE_DRIVER', { STORAGE_DRIVER: 'local' }, /local is refused in production/],
    ['EMAIL_FROM', { EMAIL_FROM: 'Troupe <hi@example.com>' }, /real, verified domain/],
    ['EMAIL_FROM', { EMAIL_FROM: 'hi@troupe.localhost' }, /real, verified domain/],
    ['WEB_ORIGIN', { WEB_ORIGIN: 'http://app.troupe-fixture.dev' }, /https in production/],
    ['PUBLIC_API_URL', { PUBLIC_API_URL: 'http://api.troupe-fixture.dev' }, /https/],
    ['CLERK_PUBLISHABLE_KEY', { CLERK_PUBLISHABLE_KEY: 'pk_live_123' }, /same Clerk instance/],
    [
      'OTEL_EXPORTER_OTLP_ENDPOINT',
      { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://otlp.troupe-fixture.dev' },
      /https in production/,
    ],
    [
      'SENTRY_DSN',
      { SENTRY_DSN: 'http://public@sentry.troupe-fixture.dev/1' },
      /https in production/,
    ],
  ])('refuses %s %o in production', (variable, change, message) => {
    expect(problemsOf({ ...PRODUCTION, ...change })).toEqual([
      { variable, message: expect.stringMatching(message) as string },
    ]);
  });

  it.each([
    ['WEB_ORIGIN', /required in production/],
    ['PUBLIC_API_URL', /required in production/],
    ['EMAIL_FROM', /required in production/],
    ['RESEND_API_KEY', /required in production/],
    ['CLERK_SECRET_KEY', /required when AUTH_MODE=clerk/],
    ['CLERK_PUBLISHABLE_KEY', /required when AUTH_MODE=clerk/],
    ['CLERK_WEBHOOK_SIGNING_SECRET', /deletions and profile changes arrive as Clerk webhooks/],
    ['AGENT_TOKEN_PEPPER', /agent tokens are kept hashed with it/],
    ['S3_ACCESS_KEY_ID', /required when STORAGE_DRIVER=s3/],
    ['S3_SECRET_ACCESS_KEY', /required when STORAGE_DRIVER=s3/],
  ])('requires %s in production', (variable, message) => {
    expect(problemsOf(without(PRODUCTION, variable))).toEqual([
      { variable, message: expect.stringMatching(message) as string },
    ]);
  });

  it('counts the proxies in front of the API: none by default, and true for one', () => {
    const proxies = (value?: string) =>
      loadConfig(value === undefined ? {} : { TRUST_PROXY: value }).http.trustedProxies;
    expect(proxies()).toBe(0);
    expect(proxies('false')).toBe(0);
    expect(proxies('true')).toBe(1);
    expect(proxies('TRUE')).toBe(1);
    expect(proxies('2')).toBe(2);
    expect(proxies(' 0 ')).toBe(0);
  });

  it('sends email through Resend with a key, to the log without one, and never to the log in production', () => {
    expect(loadConfig({ RESEND_API_KEY: 're_123' }).email.mode).toBe('resend');
    expect(loadConfig({ RESEND_API_KEY: 're_123', EMAIL_MODE: 'log' }).email.mode).toBe('log');
    expect(problemsOf({ EMAIL_MODE: 'resend' })).toEqual([
      { variable: 'RESEND_API_KEY', message: 'is required when EMAIL_MODE=resend' },
    ]);
    expect(problemsOf({ ...PRODUCTION, EMAIL_MODE: 'log' })).toEqual([
      {
        variable: 'EMAIL_MODE',
        message: expect.stringMatching(/log is refused in production/) as string,
      },
    ]);
  });

  it('runs in production with email and file storage turned off, until they are set up', () => {
    const config = loadConfig({
      ...without(
        PRODUCTION,
        'EMAIL_FROM',
        'RESEND_API_KEY',
        'S3_ENDPOINT',
        'S3_BUCKET',
        'S3_ACCESS_KEY_ID',
        'S3_SECRET_ACCESS_KEY',
      ),
      EMAIL_MODE: 'disabled',
      STORAGE_DRIVER: 'none',
    });
    expect(config.email).toMatchObject({ mode: 'disabled', resendApiKey: null });
    expect(config.storage).toEqual({ driver: 'none' });
    // Without them, production asks for both, and says how to turn them off.
    expect(
      problemsOf(
        without(
          PRODUCTION,
          'EMAIL_FROM',
          'RESEND_API_KEY',
          'S3_ENDPOINT',
          'S3_BUCKET',
          'S3_ACCESS_KEY_ID',
          'S3_SECRET_ACCESS_KEY',
        ),
      ),
    ).toEqual([
      { variable: 'EMAIL_FROM', message: expect.stringContaining('EMAIL_MODE=disabled') as string },
      {
        variable: 'STORAGE_DRIVER',
        message: expect.stringContaining('none to turn uploads off') as string,
      },
      {
        variable: 'RESEND_API_KEY',
        message: expect.stringContaining('EMAIL_MODE=disabled') as string,
      },
    ]);
  });

  it('refuses memory data in production when no database is configured', () => {
    expect(problemsOf(without(PRODUCTION, 'DATABASE_URL'))).toEqual([
      { variable: 'DATA_DRIVER', message: expect.stringMatching(/memory is refused/) as string },
    ]);
    expect(problemsOf({ ...without(PRODUCTION, 'DATABASE_URL'), DATA_DRIVER: 'postgres' })).toEqual(
      [{ variable: 'DATABASE_URL', message: 'is required when DATA_DRIVER=postgres' }],
    );
  });

  it.each(['development', 'test', 'production'])(
    'accepts only Stripe test secret keys in %s',
    (nodeEnv) => {
      const base = nodeEnv === 'production' ? PRODUCTION : { NODE_ENV: nodeEnv };
      for (const key of ['sk_live_123', 'rk_live_123', 'rk_test_123', 'pk_test_123', 'sk_test_']) {
        expect(problemsOf({ ...base, STRIPE_SECRET_KEY: key })).toEqual([
          {
            variable: 'STRIPE_SECRET_KEY',
            message: expect.stringContaining('test-mode secret key') as string,
          },
        ]);
      }
      expect(
        loadConfig({ ...base, STRIPE_SECRET_KEY: 'sk_test_123' }).stripe?.secretKey,
      ).toBeInstanceOf(Secret);
    },
  );

  it.each([
    ['NODE_ENV', 'staging', /must be one of: development, test, production/],
    ['PORT', 'abc', /whole number/],
    ['PORT', '70000', /at most 65535/],
    ['PORT', '80.5', /whole number/],
    ['LOG_LEVEL', 'loud', /must be one of/],
    ['WEB_ORIGIN', 'https://app.troupe-fixture.dev/path', /origins such as/],
    ['WEB_ORIGIN', ' , ', /origins such as/],
    ['PUBLIC_API_URL', 'ftp://files.troupe-fixture.dev', /http\(s\) URL/],
    ['PUBLIC_API_URL', 'https://api.troupe-fixture.dev/?team=1', /plain http\(s\) URL/],
    ['PUBLIC_API_URL', 'http://[::1]:4000', /plain http\(s\) URL/],
    ['TRUST_PROXY', 'maybe', /true, false or a number of proxies/],
    ['TRUST_PROXY', '10', /true, false or a number of proxies/],
    ['HTTP_BODY_LIMIT_BYTES', '10', /at least 1024/],
    ['REQUEST_TIMEOUT_MS', '50', /at least 1000/],
    ['DATA_DRIVER', 'sqlite', /memory or postgres/],
    ['DATABASE_URL', 'mysql://db/troupe', /postgres:\/\//],
    ['RUN_WORKER', 'sometimes', /true or false/],
    ['AUTH_MODE', 'none', /clerk or dev/],
    ['CLERK_SECRET_KEY', 'secret', /Clerk secret key/],
    ['CLERK_PUBLISHABLE_KEY', 'public', /Clerk publishable key/],
    ['CLERK_WEBHOOK_SIGNING_SECRET', 'abc', /whsec_/],
    ['CLERK_JWT_KEY', '-----BEGIN PUBLIC KEY-----abc-----END PUBLIC KEY-----', /PEM public key/],
    ['AGENT_TOKEN_PEPPER', 'too short', /at least 32 characters/],
    ['AGENT_TOKEN_PEPPER', `${'x'.repeat(20)} ${'y'.repeat(20)}`, /without spaces/],
    ['EMAIL_FROM', 'not an email', /sender such as/],
    ['EMAIL_FROM', 'Troupe <nobody>', /sender such as/],
    ['RESEND_API_KEY', 'key', /Resend API key/],
    ['EMAIL_MODE', 'smtp', /resend, log or disabled/],
    ['STORAGE_DRIVER', 'disk', /local, s3 or none/],
    ['S3_BUCKET', 'Bad_Bucket', /bucket name/],
    ['S3_REGION', 'US East', /region/],
    ['ANTHROPIC_API_KEY', 'abc', /Anthropic API key/],
    ['ANTHROPIC_MODEL', 'Claude Opus', /model id/],
    ['COST_MAX_CENTS', '99', /at least 100/],
    ['COST_MAX_CENTS', '100000001', /at most 100000000/],
    ['COST_MAX_CENTS', '2500.5', /whole number/],
  ])('rejects %s=%s', (variable, value, message) => {
    expect(problemsOf({ [variable]: value })).toContainEqual({
      variable,
      message: expect.stringMatching(message) as string,
    });
  });

  it('lists every problem at once, by name, without printing any value', () => {
    const env = {
      NODE_ENV: 'production',
      PORT: 'port-LEAK1',
      AUTH_MODE: 'dev',
      // A fake live key: the test proves it is refused and never printed.
      STRIPE_SECRET_KEY: 'sk_live_LEAKME42', // gitleaks:allow
      DATABASE_URL: 'mysql://admin:hunter2@db/troupe',
    };
    let error: unknown;
    try {
      loadConfig(env);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConfigError);
    const configError = error as ConfigError;
    expect(configError.problems.map((problem) => problem.variable)).toEqual([
      'PORT',
      'DATABASE_URL',
      'STRIPE_SECRET_KEY',
      'WEB_ORIGIN',
      'PUBLIC_API_URL',
      'AUTH_MODE',
      'AGENT_TOKEN_PEPPER',
      'EMAIL_FROM',
      'STORAGE_DRIVER',
      'RESEND_API_KEY',
    ]);
    expect(configError.message).toMatch(
      /^Invalid configuration\. Fix these environment variables:/,
    );
    expect(configError.message).toContain('  - STRIPE_SECRET_KEY: must be a Stripe test-mode');
    for (const value of ['LEAK1', 'LEAKME42', 'hunter2', 'mysql://']) {
      expect(configError.message).not.toContain(value);
      expect(JSON.stringify(configError.problems)).not.toContain(value);
    }
  });

  it('documents every variable in .env.example, and the example itself is valid', () => {
    const example = readFileSync(new URL('../../../../.env.example', import.meta.url), 'utf8');
    for (const name of CONFIG_VARIABLES) {
      expect(example, `${name} is missing from .env.example`).toMatch(
        new RegExp(`^#? ?${name}=`, 'm'),
      );
    }
    expect(() => loadConfig(parseEnv(example))).not.toThrow();
  });
});

describe('Secret', () => {
  it('never prints its value', async () => {
    const { inspect, format } = await import('node:util');
    const secret = new Secret('sk_test_hidden');
    for (const printed of [
      String(secret),
      `${secret.toString()}`,
      JSON.stringify({ secret }),
      inspect({ secret }),
      format('%o %s %j', secret, secret, secret),
    ]) {
      expect(printed).not.toContain('hidden');
      expect(printed).toContain('[redacted]');
    }
    expect(secret.reveal()).toBe('sk_test_hidden');
  });
});
