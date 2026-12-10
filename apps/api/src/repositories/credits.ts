import type { Credit } from '../domain/credits.js';

/** Where a page of credits resumes: after its last credit's release day and id. */
export interface CreditPosition {
  readonly releasedOn: string;
  readonly id: string;
}

export interface CreditQuery {
  /** Hidden ones too: for their member's own list. */
  readonly withHidden: boolean;
  /** Only those after this one, newest first; null from the newest. */
  readonly after: CreditPosition | null;
  readonly limit: number;
}

/** Credits (#101): one per person and project they shipped. */
export interface CreditRepository {
  /** The credit; null when there is none by that id. With `forUpdate`, locks it. */
  get(creditId: string, options?: { readonly forUpdate?: boolean }): Promise<Credit | null>;
  /**
   * A page of the person's credits, latest release first, then newest: up to `limit + 1`, so the
   * caller knows of a next.
   */
  listOf(userId: string, query: CreditQuery): Promise<Credit[]>;
  /**
   * Keeps a new credit, unless its person has one for the project already: then false, and the
   * one they have stays as it is. Only in a unit of work.
   */
  insert(credit: Credit): Promise<boolean>;
  /** Saves whether it is hidden. Only in a unit of work. */
  update(credit: Credit): Promise<void>;
  /** Deletes all of a person's credits (§13). @returns how many there were */
  deleteOf(userId: string): Promise<number>;
}
