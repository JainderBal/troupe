import { createPublicKey } from 'node:crypto';
import { z } from 'zod';
import { isPlainUrl } from '../domain/claude-code.js';
import { Secret } from './secret.js';

/**
 * Configuration comes only from environment variables, validated once at startup. Every variable
 * has a zod schema below; rules that involve several variables (production guards, "required
 * when") run after. All problems are reported together, by name, and values are never printed.
 */

export const NODE_ENVS = ['development', 'test', 'production'] as const;
export type NodeEnv = (typeof NODE_ENVS)[number];

export const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export interface HttpConfig {
  /** Browser origins allowed by CORS: the web app. */
  readonly webOrigins: readonly string[];
  /** Public URL of this API, used in links and in the `claude mcp add` command. No trailing slash. */
  readonly publicApiUrl: string;
  /**
   * How many proxies in front of the API each append the address they were called from to
   * `X-Forwarded-For`: 0 ignores the header. The client is that many entries from the right,
   * since entries further left are whatever the client sent.
   */
  readonly trustedProxies: number;
  readonly bodyLimitBytes: number;
  /** How long a request may run before it is answered with a 504 (#57). */
  readonly requestTimeoutMs: number;
  readonly rateLimitPerMinute: number;
  /** Calls one agent token may make to `/mcp` per minute (#27). */
  readonly agentRateLimitPerMinute: number;
  /** How long SIGTERM waits for in-flight requests before closing connections. */
  readonly shutdownTimeoutMs: number;
}

export type DataConfig =
  | { readonly driver: 'memory' }
  | { readonly driver: 'postgres'; readonly url: Secret; readonly directUrl: Secret };

export type AuthConfig =
  | { readonly mode: 'dev' }
  | {
      readonly mode: 'clerk';
      readonly secretKey: Secret;
      readonly publishableKey: string;
      /** Clerk's PEM public key: sessions are then verified without fetching keys from Clerk. */
      readonly jwtKey: string | null;
      readonly webhookSigningSecret: Secret | null;
    };

/**
 * How Troupe sends email: through Resend; to the log and the development mailbox (never in
 * production); or not at all, until a sending domain is verified (#32).
 */
export const EMAIL_MODES = ['resend', 'log', 'disabled'] as const;
export type EmailMode = (typeof EMAIL_MODES)[number];

export interface EmailConfig {
  readonly mode: EmailMode;
  /** The From header, for example `Troupe <hello@example.com>`. */
  readonly from: string;
  /** Set whenever `mode` is `resend`. */
  readonly resendApiKey: Secret | null;
}

export type StorageConfig =
  | { readonly driver: 'local'; readonly dir: string }
  /** No file storage (#32): uploads answer 503 `storage_not_configured`; links still work. */
  | { readonly driver: 'none' }
  | {
      readonly driver: 's3';
      readonly endpoint: string | null;
      readonly region: string;
      readonly bucket: string;
      readonly accessKeyId: string;
      readonly secretAccessKey: Secret;
      readonly forcePathStyle: boolean;
    };

/** Stripe is always in test mode: only `sk_test_` keys are accepted. */
export interface StripeConfig {
  readonly secretKey: Secret;
  readonly webhookSecret: Secret | null;
  readonly connectWebhookSecret: Secret | null;
}

export interface AnthropicConfig {
  readonly apiKey: Secret;
  readonly model: string;
}

/** Traces and metrics over OTLP (#59), when an endpoint is set. */
export interface TelemetryConfig {
  /** The collector's base URL: traces go to `/v1/traces` under it, metrics to `/v1/metrics`. */
  readonly endpoint: string;
  /** Sent with every export, such as the backend's `Authorization`. */
  readonly headers: Secret | null;
}

/** Where unexpected errors go and who hears about trouble (#59). */
export interface OpsConfig {
  /** Sentry's DSN; null without error tracking. */
  readonly sentryDsn: Secret | null;
  /** Who gets alerts and the daily money check; null to only log them. */
  readonly email: string | null;
}

/** Shared costs (#42). */
export interface CostsConfig {
  /** The most one cost is, in cents of its currency (`COST_MAX_CENTS`). */
  readonly maxCents: number;
}

/** Agent tokens (#26) are kept as an HMAC keyed with this pepper. */
export interface AgentTokenConfig {
  /** Null outside production when unset: the API then makes one that lasts until it stops. */
  readonly pepper: Secret | null;
}

export interface Config {
  readonly env: NodeEnv;
  readonly port: number;
  readonly logLevel: LogLevel;
  readonly http: HttpConfig;
  readonly data: DataConfig;
  readonly auth: AuthConfig;
  readonly email: EmailConfig;
  readonly storage: StorageConfig;
  readonly agentTokens: AgentTokenConfig;
  /** Null when Stripe is not configured: payment features answer 503 until it is. */
  readonly stripe: StripeConfig | null;
  /** Null without an Anthropic key: the daily brief uses templates. */
  readonly anthropic: AnthropicConfig | null;
  /** Null without `OTEL_EXPORTER_OTLP_ENDPOINT`: nothing is traced or sent. */
  readonly telemetry: TelemetryConfig | null;
  readonly ops: OpsConfig;
  readonly costs: CostsConfig;
  /**
   * The API runs the worker's jobs too (`RUN_WORKER`), for hosts with no worker service, such as
   * free plans (#32). With memory data it always does.
   */
  readonly runWorker: boolean;
}

export interface ConfigProblem {
  readonly variable: string;
  readonly message: string;
}

export class ConfigError extends Error {
  readonly problems: readonly ConfigProblem[];

  constructor(problems: readonly ConfigProblem[]) {
    super(
      [
        'Invalid configuration. Fix these environment variables:',
        ...problems.map((problem) => `  - ${problem.variable}: ${problem.message}`),
      ].join('\n'),
    );
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

// --- Variable schemas ---------------------------------------------------------------------------

const wholeNumber = (min: number, max: number) =>
  z.coerce
    .number({ error: 'must be a whole number' })
    .int({ error: 'must be a whole number' })
    .min(min, { error: `must be at least ${min}` })
    .max(max, { error: `must be at most ${max}` });

const flag = z.stringbool({ error: 'must be true or false' });

/** `TRUST_PROXY`: false (none), true (one) or a number of proxies. */
const proxyCount = z
  .string()
  .trim()
  .regex(/^(true|false|\d)$/i, { error: 'must be true, false or a number of proxies (0 to 9)' })
  .transform((value) => {
    const word = value.toLowerCase();
    return word === 'true' ? 1 : word === 'false' ? 0 : Number(word);
  });

const httpUrl = z
  .url({ protocol: /^https?$/, error: 'must be an http(s) URL' })
  .transform((url) => url.replace(/\/+$/, ''));

/** Troupe's own address, which goes unquoted in the `claude mcp add` command people paste (#30). */
const publicApiUrl = httpUrl.refine(isPlainUrl, {
  error:
    'must be a plain http(s) URL, with no query, fragment, credentials or characters a shell ' +
    'acts on: it goes in the command that connects Claude Code',
});

const postgresUrl = z
  .string()
  .refine(
    (value) =>
      URL.canParse(value) && ['postgres:', 'postgresql:'].includes(new URL(value).protocol),
    { error: 'must be a postgres:// connection URL' },
  );

const webhookSecret = z
  .string()
  .regex(/^whsec_\S+$/, { error: 'must be a webhook signing secret (whsec_…)' });

/**
 * `OTEL_EXPORTER_OTLP_HEADERS`, as OpenTelemetry writes it: `key=value` pairs separated by commas,
 * such as `Authorization=Basic abc…`. Values may be percent-encoded.
 */
const otlpHeaders = z
  .string()
  .regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]+=[^,]+(,\s*[A-Za-z0-9!#$%&'*+.^_`|~-]+=[^,]+)*$/, {
    error: 'must be key=value pairs separated by commas, such as Authorization=Basic abc',
  });

/** Sentry's DSN: `https://<key>@<host>/<project id>`, as Sentry's project settings show it. */
const sentryDsn = z
  .url({
    protocol: /^https?$/,
    error: 'must be a Sentry DSN, such as https://key@o1.ingest.sentry.io/1',
  })
  .refine(
    (value) => {
      const url = new URL(value);
      return url.username !== '' && url.password === '' && /\/\d+$/.test(url.pathname);
    },
    { error: 'must be a Sentry DSN, such as https://key@o1.ingest.sentry.io/1' },
  );

/**
 * The JWT public key from the Clerk dashboard, as PEM. In a one-line value `\n` stands for a line
 * break. Normalized to a standard PEM.
 */
const rsaPublicKey = z.string().transform((value, ctx) => {
  try {
    const key = createPublicKey(value.replaceAll('\\n', '\n'));
    if (key.asymmetricKeyType === 'rsa')
      return key.export({ type: 'spki', format: 'pem' }).toString();
  } catch {
    // Reported below.
  }
  ctx.addIssue({
    code: 'custom',
    message: 'must be the PEM public key from the Clerk dashboard (-----BEGIN PUBLIC KEY-----…)',
  });
  return z.NEVER;
});

function toOrigin(value: string): string | null {
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  const plain =
    (url.protocol === 'http:' || url.protocol === 'https:') &&
    url.pathname === '/' &&
    !url.search &&
    !url.hash &&
    !url.username &&
    !url.password;
  return plain ? url.origin : null;
}

const originList = z.string().transform((value, ctx) => {
  const parts = value
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  const origins = parts.map(toOrigin);
  if (origins.length === 0 || origins.some((origin) => origin === null)) {
    ctx.addIssue({
      code: 'custom',
      message:
        'must be origins such as https://app.example.com (scheme and host only), separated by commas',
    });
    return z.NEVER;
  }
  return origins as string[];
});

const SENDER = /^(?:[^<>]+?\s*<(?<address>[^<>\s]+)>|(?<bare>[^<>\s]+))$/;

const sender = z.string().transform((value, ctx) => {
  const groups = SENDER.exec(value)?.groups;
  const address = groups?.address ?? groups?.bare;
  if (!address || !z.email().safeParse(address).success) {
    ctx.addIssue({
      code: 'custom',
      message: 'must be a sender such as "Troupe <hello@example.com>" or hello@example.com',
    });
    return z.NEVER;
  }
  return { header: value, domain: address.slice(address.lastIndexOf('@') + 1).toLowerCase() };
});

const VARIABLES = {
  NODE_ENV: z
    .enum(NODE_ENVS, { error: `must be one of: ${NODE_ENVS.join(', ')}` })
    .default('development'),
  PORT: wholeNumber(0, 65_535).default(4000),
  LOG_LEVEL: z.enum(LOG_LEVELS, { error: `must be one of: ${LOG_LEVELS.join(', ')}` }).optional(),

  WEB_ORIGIN: originList.optional(),
  PUBLIC_API_URL: publicApiUrl.optional(),
  TRUST_PROXY: proxyCount.default(0),
  HTTP_BODY_LIMIT_BYTES: wholeNumber(1_024, 50 * 1_024 * 1_024).default(1_048_576),
  REQUEST_TIMEOUT_MS: wholeNumber(1_000, 120_000).default(30_000),
  RATE_LIMIT_PER_MINUTE: wholeNumber(1, 100_000).default(300),
  AGENT_RATE_LIMIT_PER_MINUTE: wholeNumber(1, 10_000).default(120),
  SHUTDOWN_TIMEOUT_MS: wholeNumber(0, 120_000).default(10_000),

  DATA_DRIVER: z.enum(['memory', 'postgres'], { error: 'must be memory or postgres' }).optional(),
  DATABASE_URL: postgresUrl.optional(),
  DATABASE_URL_DIRECT: postgresUrl.optional(),
  RUN_WORKER: flag.default(false),

  AUTH_MODE: z.enum(['clerk', 'dev'], { error: 'must be clerk or dev' }).optional(),
  CLERK_SECRET_KEY: z
    .string()
    .regex(/^sk_(test|live)_\S+$/, {
      error: 'must be a Clerk secret key (sk_test_… or sk_live_…)',
    })
    .optional(),
  CLERK_PUBLISHABLE_KEY: z
    .string()
    .regex(/^pk_(test|live)_\S+$/, {
      error: 'must be a Clerk publishable key (pk_test_… or pk_live_…)',
    })
    .optional(),
  CLERK_JWT_KEY: rsaPublicKey.optional(),
  CLERK_WEBHOOK_SIGNING_SECRET: webhookSecret.optional(),

  AGENT_TOKEN_PEPPER: z
    .string()
    .regex(/^\S{32,}$/, { error: 'must be at least 32 characters, without spaces' })
    .optional(),

  STRIPE_SECRET_KEY: z
    .string()
    .regex(/^sk_test_\S+$/, {
      error:
        'must be a Stripe test-mode secret key (sk_test_…); live and restricted keys are refused in every environment',
    })
    .optional(),
  STRIPE_WEBHOOK_SECRET: webhookSecret.optional(),
  STRIPE_CONNECT_WEBHOOK_SECRET: webhookSecret.optional(),
  // A cost (#42) is from a unit of its currency to this, in cents: 10,000 units by default.
  COST_MAX_CENTS: wholeNumber(100, 100_000_000).default(1_000_000),

  EMAIL_MODE: z.enum(EMAIL_MODES, { error: 'must be resend, log or disabled' }).optional(),
  EMAIL_FROM: sender.optional(),
  RESEND_API_KEY: z
    .string()
    .regex(/^re_\S+$/, { error: 'must be a Resend API key (re_…)' })
    .optional(),

  STORAGE_DRIVER: z
    .enum(['local', 's3', 'none'], { error: 'must be local, s3 or none' })
    .optional(),
  STORAGE_LOCAL_DIR: z.string().default('.data/uploads'),
  S3_ENDPOINT: httpUrl.optional(),
  S3_REGION: z
    .string()
    .regex(/^[a-z0-9-]+$/, { error: 'must be a region such as auto or us-east-1' })
    .default('auto'),
  S3_BUCKET: z
    .string()
    .regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, { error: 'must be a valid bucket name' })
    .optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_FORCE_PATH_STYLE: flag.default(false),

  ANTHROPIC_API_KEY: z
    .string()
    .regex(/^sk-ant-\S+$/, { error: 'must be an Anthropic API key (sk-ant-…)' })
    .optional(),
  ANTHROPIC_MODEL: z
    .string()
    .regex(/^[a-z0-9][a-z0-9.-]*$/, { error: 'must be a model id such as claude-opus-5-5' })
    .default('claude-opus-5-5'),

  // Observability (#59): every one is optional, and without them nothing is sent anywhere.
  OTEL_EXPORTER_OTLP_ENDPOINT: httpUrl.optional(),
  OTEL_EXPORTER_OTLP_HEADERS: otlpHeaders.optional(),
  SENTRY_DSN: sentryDsn.optional(),
  OPS_EMAIL: z.email({ error: 'must be an email address' }).optional(),
} as const;

/** Every variable Troupe reads, in documentation order. `.env.example` lists each one. */
export const CONFIG_VARIABLES = Object.keys(VARIABLES) as readonly (keyof typeof VARIABLES)[];

type Variables = { -readonly [K in keyof typeof VARIABLES]: z.output<(typeof VARIABLES)[K]> };
type Env = Readonly<Record<string, string | undefined>>;

const DEFAULT_LOG_LEVEL: Readonly<Record<NodeEnv, LogLevel>> = {
  development: 'debug',
  test: 'silent',
  production: 'info',
};

/** Sender domains that can never be verified with an email provider. */
const RESERVED_EMAIL_DOMAIN =
  /(^|\.)(localhost|local|test|example|invalid|example\.(com|net|org))$/;

// --- Loading ------------------------------------------------------------------------------------

function readVariables(env: Env, problems: ConfigProblem[]): Partial<Variables> {
  const values: Record<string, unknown> = {};
  for (const [name, schema] of Object.entries(VARIABLES) as [string, z.ZodType][]) {
    // A blank value (`KEY=` in .env) counts as unset.
    const raw = env[name]?.trim();
    const result = schema.safeParse(raw === '' ? undefined : raw);
    if (result.success) values[name] = result.data;
    else
      problems.push({ variable: name, message: result.error.issues[0]?.message ?? 'is invalid' });
  }
  return values;
}

interface Derived {
  readonly env: NodeEnv;
  readonly production: boolean;
  readonly dataDriver: 'memory' | 'postgres';
  readonly authMode: 'clerk' | 'dev';
  readonly emailMode: EmailMode;
  readonly storageDriver: 'local' | 's3' | 'none';
}

/**
 * Drivers default from what is set: a database URL means Postgres, a bucket means S3. Presence is
 * read from the raw environment, so a malformed DATABASE_URL is reported once, as malformed, and
 * not again as "memory is refused".
 */
function derive(values: Partial<Variables>, env: Env): Derived {
  const isSet = (name: keyof typeof VARIABLES) => Boolean(env[name]?.trim());
  const nodeEnv = values.NODE_ENV ?? 'development';
  return {
    env: nodeEnv,
    production: nodeEnv === 'production',
    dataDriver: values.DATA_DRIVER ?? (isSet('DATABASE_URL') ? 'postgres' : 'memory'),
    authMode: values.AUTH_MODE ?? (nodeEnv === 'production' ? 'clerk' : 'dev'),
    emailMode:
      values.EMAIL_MODE ?? (isSet('RESEND_API_KEY') || nodeEnv === 'production' ? 'resend' : 'log'),
    storageDriver: values.STORAGE_DRIVER ?? (isSet('S3_BUCKET') ? 's3' : 'local'),
  };
}

type Report = (variable: keyof typeof VARIABLES, message: string) => void;

function checkProductionGuards(values: Partial<Variables>, derived: Derived, report: Report): void {
  if (!values.WEB_ORIGIN) {
    report('WEB_ORIGIN', 'is required in production: the web app origin');
  } else if (values.WEB_ORIGIN.some((origin) => !origin.startsWith('https://'))) {
    report('WEB_ORIGIN', 'must use https in production');
  }
  if (!values.PUBLIC_API_URL) {
    report('PUBLIC_API_URL', 'is required in production: the public URL of this API');
  } else if (!values.PUBLIC_API_URL.startsWith('https://')) {
    report('PUBLIC_API_URL', 'must use https in production');
  }
  // Traces and error reports leave the process: never in the clear (#59).
  if (values.OTEL_EXPORTER_OTLP_ENDPOINT?.startsWith('http://')) {
    report('OTEL_EXPORTER_OTLP_ENDPOINT', 'must use https in production');
  }
  if (values.SENTRY_DSN?.startsWith('http://')) {
    report('SENTRY_DSN', 'must use https in production');
  }
  if (derived.dataDriver === 'memory') {
    report('DATA_DRIVER', 'memory is refused in production: data would be lost on restart');
  }
  if (derived.authMode === 'dev') {
    report('AUTH_MODE', 'dev is refused in production: it skips real sign-in');
  } else if (!values.CLERK_WEBHOOK_SIGNING_SECRET) {
    report(
      'CLERK_WEBHOOK_SIGNING_SECRET',
      'is required in production: account deletions and profile changes arrive as Clerk webhooks',
    );
  }
  if (!values.AGENT_TOKEN_PEPPER) {
    report(
      'AGENT_TOKEN_PEPPER',
      'is required in production: agent tokens are kept hashed with it, and a new one ends them all',
    );
  }
  if (derived.emailMode === 'log') {
    report('EMAIL_MODE', 'log is refused in production: addresses and links would go to the log');
  } else if (derived.emailMode === 'resend') {
    if (!values.EMAIL_FROM) {
      report(
        'EMAIL_FROM',
        'is required in production: a sender on a domain verified in Resend (or EMAIL_MODE=disabled)',
      );
    } else if (RESERVED_EMAIL_DOMAIN.test(values.EMAIL_FROM.domain)) {
      report('EMAIL_FROM', 'must use a real, verified domain in production');
    }
  }
  if (derived.storageDriver === 'local') {
    report(
      'STORAGE_DRIVER',
      'local is refused in production: the disk is wiped on redeploy (set S3_BUCKET, or none to ' +
        'turn uploads off)',
    );
  }
}

function checkRules(values: Partial<Variables>, derived: Derived, report: Report): void {
  if (derived.production) checkProductionGuards(values, derived, report);

  if (derived.dataDriver === 'postgres' && !values.DATABASE_URL) {
    report('DATABASE_URL', 'is required when DATA_DRIVER=postgres');
  }
  if (derived.authMode === 'clerk') {
    if (!values.CLERK_SECRET_KEY) report('CLERK_SECRET_KEY', 'is required when AUTH_MODE=clerk');
    if (!values.CLERK_PUBLISHABLE_KEY) {
      report('CLERK_PUBLISHABLE_KEY', 'is required when AUTH_MODE=clerk');
    } else if (
      values.CLERK_SECRET_KEY &&
      values.CLERK_SECRET_KEY.split('_')[1] !== values.CLERK_PUBLISHABLE_KEY.split('_')[1]
    ) {
      report('CLERK_PUBLISHABLE_KEY', 'must come from the same Clerk instance as the secret key');
    }
  }
  if (derived.emailMode === 'resend' && !values.RESEND_API_KEY) {
    report(
      'RESEND_API_KEY',
      derived.production
        ? 'is required in production to send email (or EMAIL_MODE=disabled)'
        : 'is required when EMAIL_MODE=resend',
    );
  }
  if (derived.storageDriver === 's3') {
    for (const name of ['S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'] as const) {
      if (!values[name]) report(name, 'is required when STORAGE_DRIVER=s3');
    }
  }
}

/** Values the rules above guarantee; reaching the throw would be a bug in `checkRules`. */
function present<T>(value: T | undefined, name: string): T {
  if (value === undefined) throw new Error(`${name} should have been checked`);
  return value;
}

function secretOrNull(value: string | undefined): Secret | null {
  return value === undefined ? null : new Secret(value);
}

function toConfig(v: Variables, derived: Derived): Config {
  return {
    env: derived.env,
    port: v.PORT,
    logLevel: v.LOG_LEVEL ?? DEFAULT_LOG_LEVEL[derived.env],
    http: {
      webOrigins: v.WEB_ORIGIN ?? ['http://localhost:5173'],
      publicApiUrl: v.PUBLIC_API_URL ?? `http://localhost:${v.PORT}`,
      trustedProxies: v.TRUST_PROXY,
      bodyLimitBytes: v.HTTP_BODY_LIMIT_BYTES,
      requestTimeoutMs: v.REQUEST_TIMEOUT_MS,
      rateLimitPerMinute: v.RATE_LIMIT_PER_MINUTE,
      agentRateLimitPerMinute: v.AGENT_RATE_LIMIT_PER_MINUTE,
      shutdownTimeoutMs: v.SHUTDOWN_TIMEOUT_MS,
    },
    data:
      derived.dataDriver === 'postgres'
        ? {
            driver: 'postgres',
            url: new Secret(present(v.DATABASE_URL, 'DATABASE_URL')),
            directUrl: new Secret(v.DATABASE_URL_DIRECT ?? present(v.DATABASE_URL, 'DATABASE_URL')),
          }
        : { driver: 'memory' },
    auth:
      derived.authMode === 'clerk'
        ? {
            mode: 'clerk',
            secretKey: new Secret(present(v.CLERK_SECRET_KEY, 'CLERK_SECRET_KEY')),
            publishableKey: present(v.CLERK_PUBLISHABLE_KEY, 'CLERK_PUBLISHABLE_KEY'),
            jwtKey: v.CLERK_JWT_KEY ?? null,
            webhookSigningSecret: secretOrNull(v.CLERK_WEBHOOK_SIGNING_SECRET),
          }
        : { mode: 'dev' },
    email: {
      mode: derived.emailMode,
      from: v.EMAIL_FROM?.header ?? 'Troupe <no-reply@troupe.localhost>',
      resendApiKey: secretOrNull(v.RESEND_API_KEY),
    },
    storage:
      derived.storageDriver === 's3'
        ? {
            driver: 's3',
            endpoint: v.S3_ENDPOINT ?? null,
            region: v.S3_REGION,
            bucket: present(v.S3_BUCKET, 'S3_BUCKET'),
            accessKeyId: present(v.S3_ACCESS_KEY_ID, 'S3_ACCESS_KEY_ID'),
            secretAccessKey: new Secret(present(v.S3_SECRET_ACCESS_KEY, 'S3_SECRET_ACCESS_KEY')),
            forcePathStyle: v.S3_FORCE_PATH_STYLE,
          }
        : derived.storageDriver === 'none'
          ? { driver: 'none' }
          : { driver: 'local', dir: v.STORAGE_LOCAL_DIR },
    agentTokens: { pepper: secretOrNull(v.AGENT_TOKEN_PEPPER) },
    stripe: v.STRIPE_SECRET_KEY
      ? {
          secretKey: new Secret(v.STRIPE_SECRET_KEY),
          webhookSecret: secretOrNull(v.STRIPE_WEBHOOK_SECRET),
          connectWebhookSecret: secretOrNull(v.STRIPE_CONNECT_WEBHOOK_SECRET),
        }
      : null,
    anthropic: v.ANTHROPIC_API_KEY
      ? { apiKey: new Secret(v.ANTHROPIC_API_KEY), model: v.ANTHROPIC_MODEL }
      : null,
    telemetry: v.OTEL_EXPORTER_OTLP_ENDPOINT
      ? {
          endpoint: v.OTEL_EXPORTER_OTLP_ENDPOINT,
          headers: secretOrNull(v.OTEL_EXPORTER_OTLP_HEADERS),
        }
      : null,
    ops: { sentryDsn: secretOrNull(v.SENTRY_DSN), email: v.OPS_EMAIL ?? null },
    costs: { maxCents: v.COST_MAX_CENTS },
    runWorker: v.RUN_WORKER,
  };
}

/**
 * Validates the environment and returns the typed configuration.
 *
 * @throws ConfigError listing every problem by variable name, without values.
 */
export function loadConfig(env: Env): Config {
  const problems: ConfigProblem[] = [];
  const values = readVariables(env, problems);
  const derived = derive(values, env);

  // One problem per variable: a value that failed its schema is not reported again by a rule.
  const reported = new Set(problems.map((problem) => problem.variable));
  checkRules(values, derived, (variable, message) => {
    if (reported.has(variable)) return;
    reported.add(variable);
    problems.push({ variable, message });
  });

  if (problems.length > 0) throw new ConfigError(problems);
  return toConfig(values as Variables, derived);
}
