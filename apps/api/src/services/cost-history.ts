import {
  type CostChange,
  type CostChangeCause,
  type CostChangeDetails,
  costChange,
} from '../domain/cost-changes.js';
import type { Cost } from '../domain/costs.js';
import type { IdGenerator } from '../ports/ids.js';
import type { CostChangeRepository } from '../repositories/cost-changes.js';

export interface CostHistoryDeps {
  readonly changes: CostChangeRepository;
  readonly ids: IdGenerator;
}

/**
 * Keeps each cost's history (#44): every change, in the unit that makes it, with the person who
 * made it or the rule that did.
 */
export class CostHistory {
  readonly #deps: CostHistoryDeps;

  constructor(deps: CostHistoryDeps) {
    this.#deps = deps;
  }

  /** Records the change from `before` (null for a new cost) to `after`. In a unit of work. */
  async record(
    before: Pick<Cost, 'status'> | null,
    after: Pick<Cost, 'id' | 'status' | 'version' | 'updatedAt'>,
    cause: CostChangeCause,
    details?: CostChangeDetails,
  ): Promise<CostChange> {
    const change = costChange({ id: this.#deps.ids.next(), before, after, cause, details });
    await this.#deps.changes.insert(change);
    return change;
  }

  /** The cost's changes, in the order they were made. */
  of(costId: string): Promise<CostChange[]> {
    return this.#deps.changes.ofCost(costId);
  }
}
