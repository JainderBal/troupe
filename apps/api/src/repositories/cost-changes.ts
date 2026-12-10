import type { CostChange } from '../domain/cost-changes.js';

/** Each cost's history (#44): its changes, kept as long as it is. */
export interface CostChangeRepository {
  /** Keeps a change. Only in a unit of work, the one that made it. */
  insert(change: CostChange): Promise<void>;
  /** The cost's changes, in the order they were made. */
  ofCost(costId: string): Promise<CostChange[]>;
}

/** In the order they were made, then by id. */
export function changesInOrder(a: CostChange, b: CostChange): number {
  return a.at.getTime() - b.at.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
