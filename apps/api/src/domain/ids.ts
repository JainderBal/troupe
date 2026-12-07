const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Whether the text is a UUID, the shape of every Troupe id. Ids from requests and cursors are
 * checked before they reach a query: Postgres refuses to compare a uuid column with other text.
 */
export function isUuid(value: string): boolean {
  return UUID.test(value);
}
