/** Postgres error codes (SQLSTATE) that Troupe reacts to. */
export const SQLSTATE = {
  uniqueViolation: '23505',
  foreignKeyViolation: '23503',
  serializationFailure: '40001',
  deadlockDetected: '40P01',
} as const;

const SQLSTATE_SHAPE = /^[0-9A-Z]{5}$/;

/**
 * The SQLSTATE of a database error, looking through wrappers: Drizzle wraps driver errors and
 * keeps the original as `cause`.
 */
export function sqlStateOf(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth += 1) {
    if (
      'code' in current &&
      typeof current.code === 'string' &&
      SQLSTATE_SHAPE.test(current.code)
    ) {
      return current.code;
    }
    current = 'cause' in current ? current.cause : undefined;
  }
  return undefined;
}

/** The name of the constraint a database error broke, looking through wrappers like `sqlStateOf`. */
export function constraintOf(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth += 1) {
    if ('constraint' in current && typeof current.constraint === 'string') {
      return current.constraint;
    }
    current = 'cause' in current ? current.cause : undefined;
  }
  return undefined;
}
