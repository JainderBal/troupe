import type { Cost, CostStatus } from '../domain/costs.js';
import type { TimePosition } from '../domain/pagination.js';

/** Which of a project's costs to list: newest first, from after `before`. */
export interface CostQuery {
  /** Only costs in this status; all of them when null. */
  readonly status: CostStatus | null;
  readonly before: TimePosition | null;
  readonly limit: number;
}

/** Shared costs (#42), with each one's shares and the approvals of its versions. */
export interface CostRepository {
  /** Keeps a new cost with its shares and approvals. Only in a unit of work. */
  insert(cost: Cost): Promise<void>;
  /**
   * Saves a cost: its status and its terms, its shares as they are now, and the approvals of its
   * version that aren't kept yet. Approvals of earlier versions stay, as the record of who
   * approved what. Only in a unit of work.
   */
  update(cost: Cost): Promise<void>;
  /** The project's cost; null when it has none by that id. With `forUpdate`, locks it. */
  get(
    projectId: string,
    costId: string,
    options?: { readonly forUpdate?: boolean },
  ): Promise<Cost | null>;
  /** The project's costs, newest first, up to `limit + 1`. */
  list(projectId: string, query: CostQuery): Promise<Cost[]>;
  /**
   * The project's costs whose money isn't released yet (#44), oldest first. With `forUpdate`,
   * locks them.
   */
  unreleased(projectId: string, options?: { readonly forUpdate?: boolean }): Promise<Cost[]>;
  /** Costs in `status` across projects, oldest first: up to `limit`. */
  withStatus(status: CostStatus, limit: number): Promise<Cost[]>;
}

/** Newest first, then by id, as costs are listed. */
export function newestCostsFirst(a: Cost, b: Cost): number {
  return b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}
