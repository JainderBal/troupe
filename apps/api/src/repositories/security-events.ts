import type { TimePosition } from '../domain/pagination.js';
import type { SecurityEvent } from '../domain/security-events.js';

export interface SecurityEventQuery {
  /** Only those before this one, newest first; null from the newest. */
  readonly after: TimePosition | null;
  readonly limit: number;
}

/** People's security logs (#57): one entry per event, in the log of the person it concerns. */
export interface SecurityEventRepository {
  /**
   * Keeps an entry. Returns false, and keeps nothing, when its event is kept already: it was
   * delivered before. Only in a unit of work.
   */
  insert(event: SecurityEvent): Promise<boolean>;
  /**
   * A page of the person's log, newest first (ties by id, highest first): up to `limit + 1`, so
   * the caller knows of a next.
   */
  listOf(userId: string, query: SecurityEventQuery): Promise<SecurityEvent[]>;
  /** Deletes a person's whole log (§13). @returns how many entries there were */
  deleteOf(userId: string): Promise<number>;
}
