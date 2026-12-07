import { integer } from 'drizzle-orm/pg-core';
import { FIRST_VERSION } from '../../domain/versioning.js';

/**
 * The optimistic-concurrency version of a row (see `domain/versioning.ts`): FIRST_VERSION when
 * inserted, one more with every change. Services load the row with `getForUpdate`, call
 * `assertVersion`, then save `nextVersion`.
 */
export function versionColumn() {
  return integer().notNull().default(FIRST_VERSION);
}
