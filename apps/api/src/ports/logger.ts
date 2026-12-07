export type LogFields = Readonly<Record<string, unknown>>;

/**
 * Structured logger. The signature matches pino (`logger.info({ fields }, 'message')`), which is
 * the production implementation. Never log secrets, tokens, emails or request bodies.
 */
export interface Logger {
  debug(fields: LogFields, message: string): void;
  info(fields: LogFields, message: string): void;
  warn(fields: LogFields, message: string): void;
  error(fields: LogFields, message: string): void;
  child(bindings: LogFields): Logger;
}
