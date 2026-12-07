import type { IdGenerator } from '../ports/ids.js';

/**
 * Predictable, valid UUID-shaped ids for tests: 00000000-0000-7000-8000-000000000001, ...002.
 * They sort in creation order, like production UUIDv7 ids.
 */
export class SequentialIds implements IdGenerator {
  private counter = 0;

  next(): string {
    this.counter += 1;
    return `00000000-0000-7000-8000-${this.counter.toString(16).padStart(12, '0')}`;
  }
}
