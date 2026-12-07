import { pino, type DestinationStream } from 'pino';
import type { LogFields, Logger } from '../ports/logger.js';

export const REDACTED = '[redacted]';

/**
 * Keys whose values are never written: credentials, tokens, cookies, signatures, connection
 * strings. Matching is by substring, so `stripeSecretKey`, `x-api-key` and `sessionToken` are
 * covered. Numbers and booleans are kept (`inputTokens: 120` is a count, not a secret).
 */
const SENSITIVE_KEY =
  /authorization|cookie|passw(or)?d|secret|token|api[-_]?key|private[-_]?key|signature|credential|dsn|database[-_]?url/i;

const MAX_DEPTH = 8;

function isPlainObject(value: object): value is Record<string, unknown> {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Returns a copy of `value` with sensitive keys replaced at any depth. Class instances are left to
 * their own serialization (`Secret` already prints `[redacted]`).
 */
export function redact(value: unknown, depth = 0): unknown {
  if (value === null || typeof value !== 'object' || depth > MAX_DEPTH) return value;
  if (Array.isArray(value)) return value.map((item: unknown) => redact(item, depth + 1));
  if (!isPlainObject(value)) return value;

  const copy: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    const hidden =
      SENSITIVE_KEY.test(key) &&
      (typeof item === 'string' || (typeof item === 'object' && item !== null));
    copy[key] = hidden ? REDACTED : redact(item, depth + 1);
  }
  return copy;
}

export interface PinoLoggerOptions {
  readonly level: string;
  /** Fields on every line, such as the service name. */
  readonly base?: Readonly<Record<string, unknown>>;
  /** Where lines go; standard output by default. Tests pass an in-memory stream. */
  readonly destination?: DestinationStream;
}

type PinoInstance = ReturnType<typeof pino>;

/**
 * Redacts in the adapter rather than with pino's formatters: pino does not run the root
 * formatters on child-logger bindings, and request loggers are children.
 */
class RedactingLogger implements Logger {
  readonly #pino: PinoInstance;

  constructor(instance: PinoInstance) {
    this.#pino = instance;
  }

  debug(fields: LogFields, message: string): void {
    this.#pino.debug(redact(fields), message);
  }

  info(fields: LogFields, message: string): void {
    this.#pino.info(redact(fields), message);
  }

  warn(fields: LogFields, message: string): void {
    this.#pino.warn(redact(fields), message);
  }

  error(fields: LogFields, message: string): void {
    this.#pino.error(redact(fields), message);
  }

  child(bindings: LogFields): Logger {
    return new RedactingLogger(this.#pino.child(redact(bindings) as Record<string, unknown>));
  }
}

/** The production logger: one JSON line per entry, ISO timestamps, sensitive keys redacted. */
export function createPinoLogger(options: PinoLoggerOptions): Logger {
  const settings = {
    level: options.level,
    base: redact({ ...options.base }) as Record<string, unknown>,
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: { level: (label: string) => ({ level: label }) },
  };
  return new RedactingLogger(
    options.destination ? pino(settings, options.destination) : pino(settings),
  );
}
