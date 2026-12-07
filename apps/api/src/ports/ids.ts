/** Generates ids for new records. Production uses time-ordered UUIDv7. */
export interface IdGenerator {
  next(): string;
}
