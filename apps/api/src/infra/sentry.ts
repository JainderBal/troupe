import { randomUUID } from 'node:crypto';
import { isDomainError } from '../domain/errors.js';
import type { Clock } from '../ports/clock.js';
import type { ErrorContext, ErrorReporter } from '../ports/error-reporter.js';
import type { Logger } from '../ports/logger.js';
import type { Telemetry } from '../ports/telemetry.js';
import { scrubPath, scrubText } from './scrub.js';

/** The longest an error report may take to send. */
const SEND_TIMEOUT_MS = 5_000;
/** At most this many reports a minute: a storm of one failure must not use up the month's quota. */
export const REPORTS_PER_MINUTE = 10;
/** How far down an error's `cause` chain a report goes. */
const MAX_CAUSES = 5;
const MAX_FRAMES = 50;
const MAX_MESSAGE_LENGTH = 1_000;

export interface SentryDsn {
  /** Where envelopes go: `https://<host>/api/<project>/envelope/`. */
  readonly envelopeUrl: string;
  /** The DSN's public key, which identifies the project; not a secret by Sentry's own account. */
  readonly publicKey: string;
}

/** Reads `https://<key>@<host>[/<path>]/<project id>`, as Sentry's project settings show it. */
export function parseDsn(dsn: string): SentryDsn {
  const url = new URL(dsn);
  const match = /^(.*)\/(\d+)$/.exec(url.pathname);
  if (url.username === '' || match === null) throw new Error('Not a Sentry DSN.');
  const [, prefix = '', projectId = ''] = match;
  return {
    envelopeUrl: `${url.protocol}//${url.host}${prefix}/api/${projectId}/envelope/`,
    publicKey: decodeURIComponent(url.username),
  };
}

interface StackFrame {
  readonly filename: string;
  readonly function?: string;
  readonly lineno?: number;
  readonly colno?: number;
  readonly in_app: boolean;
}

/**
 * A line of a V8 stack: `at`, the function up to its first `(`, then where it is. A function name
 * holds no `(`, so a line is read in time in proportion to its length.
 */
const FRAME = /^\s*at (?:async )?(?:([^(]+?) \()?(.+?):(\d+):(\d+)\)?$/;
/** Longer lines are no frame of V8's, but can be part of the message: they aren't read. */
const MAX_FRAME_LINE = 1_024;

/** A V8 stack's frames, oldest first as Sentry wants them, with scrubbed paths. */
export function framesOf(stack: string | undefined, appRoot: string): StackFrame[] {
  if (stack === undefined) return [];
  const frames: StackFrame[] = [];
  for (const line of stack.split('\n')) {
    if (line.length > MAX_FRAME_LINE) continue;
    const match = FRAME.exec(line);
    if (match === null) continue;
    const [, fn, file = '', lineno = '0', colno = '0'] = match;
    const filename = scrubPath(file, appRoot);
    frames.push({
      filename,
      ...(fn === undefined ? {} : { function: fn }),
      lineno: Number(lineno),
      colno: Number(colno),
      in_app: !filename.includes('node_modules') && !filename.startsWith('node:'),
    });
    if (frames.length === MAX_FRAMES) break;
  }
  return frames.reverse();
}

interface ExceptionValue {
  readonly type: string;
  readonly value: string;
  readonly stacktrace?: { readonly frames: readonly StackFrame[] };
  readonly mechanism: { readonly type: 'generic'; readonly handled: boolean };
}

/**
 * What a thrown value that is no `Error` says: a string or a number as it is, anything else only
 * by its kind, so an object's fields never leave.
 */
function thrownText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  return `Something that is not an Error was thrown: ${value === null ? 'null' : typeof value}.`;
}

/** The error and its causes, the root cause first, as Sentry orders a chain. */
function exceptionsOf(error: unknown, appRoot: string, handled: boolean): ExceptionValue[] {
  const chain: ExceptionValue[] = [];
  let current: unknown = error;
  for (let depth = 0; depth <= MAX_CAUSES && current !== undefined; depth += 1) {
    const link = current;
    const frames = link instanceof Error ? framesOf(link.stack, appRoot) : [];
    const message = link instanceof Error ? link.message : thrownText(link);
    chain.push({
      type: link instanceof Error ? link.name : 'Error',
      value: scrubText(message).slice(0, MAX_MESSAGE_LENGTH),
      ...(frames.length === 0 ? {} : { stacktrace: { frames } }),
      mechanism: { type: 'generic', handled },
    });
    current = link instanceof Error ? link.cause : undefined;
  }
  return chain.reverse();
}

export interface SentryEventInput {
  readonly error: unknown;
  readonly context: ErrorContext;
  readonly eventId: string;
  readonly at: Date;
  readonly environment: string;
  /** `api`, `worker` or `script`. */
  readonly role: string;
  readonly traceId: string | null;
  /** The app's folder, which file paths are made relative to. */
  readonly appRoot: string;
}

/**
 * The event Sentry receives (#59). It holds the error's type, its scrubbed message and stack, and
 * where it happened by Troupe's own names; no request, headers, body, user, address or host name.
 */
export function sentryEvent(input: SentryEventInput): Record<string, unknown> {
  const { context } = input;
  return {
    event_id: input.eventId,
    timestamp: input.at.getTime() / 1_000,
    platform: 'node',
    level: 'error',
    logger: 'troupe',
    environment: input.environment,
    tags: {
      source: context.source,
      role: input.role,
      ...(context.where === undefined ? {} : { where: scrubText(context.where) }),
      ...(context.id === undefined ? {} : { id: context.id }),
      ...(input.traceId === null ? {} : { trace_id: input.traceId }),
    },
    exception: {
      values: exceptionsOf(input.error, input.appRoot, context.source !== 'process'),
    },
  };
}

/** One event in Sentry's envelope format: a header line, an item header line, the event. */
export function envelopeOf(event: Record<string, unknown>, sentAt: Date): string {
  const item = JSON.stringify(event);
  return [
    JSON.stringify({ event_id: event['event_id'], sent_at: sentAt.toISOString() }),
    JSON.stringify({ type: 'event', length: Buffer.byteLength(item) }),
    item,
  ].join('\n');
}

export interface SentryReporterOptions {
  readonly dsn: string;
  readonly environment: string;
  readonly role: string;
  readonly logger: Logger;
  readonly clock: Clock;
  /** For the trace id of the work that failed. */
  readonly telemetry: Telemetry;
  /** The app's folder; the process's working folder by default. */
  readonly appRoot?: string;
  /** Replaced in tests. */
  readonly fetch?: typeof fetch;
}

/**
 * Sends unexpected errors to Sentry (#59), with no SDK: one envelope per error over `fetch`, so
 * Troupe decides every field that leaves (see `sentryEvent`). Domain errors are never sent. At
 * most `REPORTS_PER_MINUTE` go a minute, and none while Sentry asks Troupe to wait (429).
 */
export class SentryReporter implements ErrorReporter {
  readonly #options: SentryReporterOptions;
  readonly #dsn: SentryDsn;
  readonly #fetch: typeof fetch;
  readonly #appRoot: string;
  readonly #inFlight = new Set<Promise<void>>();
  #sentAt: number[] = [];
  #pausedUntil = 0;
  #dropped = 0;

  constructor(options: SentryReporterOptions) {
    this.#options = options;
    this.#dsn = parseDsn(options.dsn);
    this.#fetch = options.fetch ?? fetch;
    this.#appRoot = options.appRoot ?? process.cwd();
  }

  report(error: unknown, context: ErrorContext): void {
    if (isDomainError(error)) return;
    const now = this.#options.clock.now();
    if (!this.#allowed(now.getTime())) return;
    const event = sentryEvent({
      error,
      context,
      eventId: randomUUID().replaceAll('-', ''),
      at: now,
      environment: this.#options.environment,
      role: this.#options.role,
      traceId: this.#options.telemetry.traceId(),
      appRoot: this.#appRoot,
    });
    const sending = this.#send(envelopeOf(event, now)).finally(() => {
      this.#inFlight.delete(sending);
    });
    this.#inFlight.add(sending);
  }

  async flush(timeoutMs: number): Promise<void> {
    if (this.#inFlight.size === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
      timer.unref();
    });
    await Promise.race([Promise.allSettled([...this.#inFlight]), timeout]);
    clearTimeout(timer);
  }

  #allowed(now: number): boolean {
    this.#sentAt = this.#sentAt.filter((at) => now - at < 60_000);
    if (now < this.#pausedUntil || this.#sentAt.length >= REPORTS_PER_MINUTE) {
      if (this.#dropped === 0) {
        this.#options.logger.warn({}, 'error reports held back: too many, or Sentry asked to wait');
      }
      this.#dropped += 1;
      return false;
    }
    this.#dropped = 0;
    this.#sentAt.push(now);
    return true;
  }

  async #send(body: string): Promise<void> {
    const { logger, clock } = this.#options;
    try {
      const response = await this.#fetch(this.#dsn.envelopeUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-sentry-envelope',
          'X-Sentry-Auth': `Sentry sentry_version=7, sentry_client=troupe/1.0.0, sentry_key=${this.#dsn.publicKey}`,
        },
        body,
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      if (response.status === 429) {
        const seconds = Number(response.headers.get('retry-after'));
        const waitMs = (Number.isFinite(seconds) && seconds > 0 ? seconds : 60) * 1_000;
        this.#pausedUntil = clock.now().getTime() + waitMs;
        logger.warn({ waitMs }, 'error tracker asked to wait');
      } else if (!response.ok) {
        logger.warn({ status: response.status }, 'error report refused');
      }
    } catch (error) {
      logger.warn(
        { err: error instanceof Error ? error.message : String(error) },
        'error report not sent',
      );
    }
  }
}
