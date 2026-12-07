import { inspect } from 'node:util';

const REDACTED = '[redacted]';

/**
 * A configuration value that must never be printed: API keys, webhook secrets, connection strings.
 * `String(secret)`, template literals, `JSON.stringify` and `util.inspect` (console, pino, error
 * reports) all show `[redacted]`. Only `reveal()` returns the value, and the composition root calls
 * it where the value is handed to a client library.
 */
export class Secret {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
  }

  reveal(): string {
    return this.#value;
  }

  toString(): string {
    return REDACTED;
  }

  toJSON(): string {
    return REDACTED;
  }

  [inspect.custom](): string {
    return `Secret(${REDACTED})`;
  }
}
