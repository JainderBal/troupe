import type { LogFields, Logger } from '../ports/logger.js';

export interface LogEntry {
  readonly level: 'debug' | 'info' | 'warn' | 'error';
  readonly message: string;
  readonly fields: LogFields;
}

/** Captures log entries so tests can assert on them. Children share the parent's entries. */
export class MemoryLogger implements Logger {
  readonly entries: LogEntry[];
  private readonly bindings: LogFields;

  constructor(entries: LogEntry[] = [], bindings: LogFields = {}) {
    this.entries = entries;
    this.bindings = bindings;
  }

  debug(fields: LogFields, message: string): void {
    this.entries.push({ level: 'debug', message, fields: { ...this.bindings, ...fields } });
  }

  info(fields: LogFields, message: string): void {
    this.entries.push({ level: 'info', message, fields: { ...this.bindings, ...fields } });
  }

  warn(fields: LogFields, message: string): void {
    this.entries.push({ level: 'warn', message, fields: { ...this.bindings, ...fields } });
  }

  error(fields: LogFields, message: string): void {
    this.entries.push({ level: 'error', message, fields: { ...this.bindings, ...fields } });
  }

  child(bindings: LogFields): Logger {
    return new MemoryLogger(this.entries, { ...this.bindings, ...bindings });
  }

  find(message: string): LogEntry | undefined {
    return this.entries.find((entry) => entry.message === message);
  }
}

export const silentLogger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => silentLogger,
};
