import { type Cost, type CostLapseReason, costLapses, lapsedCost } from '../domain/costs.js';
import type { EventActor } from '../domain/events.js';
import type { Clock } from '../ports/clock.js';
import type { CostRepository } from '../repositories/costs.js';
import type { ContributionCanceller } from './contributions.js';
import type { EventRecorder } from './events.js';

export interface CostLapserDeps {
  readonly costs: CostRepository;
  /** Stops asking for the shares of a cost that lapses (#43), and gives back those paid (#44). */
  readonly canceller: ContributionCanceller;
  readonly events: EventRecorder;
  readonly clock: Clock;
}

/**
 * Cancels shared costs (#42) that a change leaves without the team's agreement: when someone
 * joins or leaves the work, every cost not yet released, as each asked the team as it was; when
 * the project is cancelled, every one too; when it is completed, the open ones, which no one can
 * approve any more. Rules cancel one cost too (#44): its deadline passed before everyone paid, or
 * its buyer couldn't be paid in time. Whatever members paid for a lapsed cost is given back. In
 * the caller's unit, under the project's lock; memberships, agreements, the lifecycle, cancelling
 * a funded project and the cost sweep call it.
 */
export class CostLapser {
  readonly #deps: CostLapserDeps;

  constructor(deps: CostLapserDeps) {
    this.#deps = deps;
  }

  /** Cancels every cost of the project that `reason` ends. */
  async lapse(projectId: string, actor: EventActor, reason: CostLapseReason): Promise<void> {
    for (const cost of await this.#deps.costs.unreleased(projectId, { forUpdate: true })) {
      if (costLapses(cost, reason)) await this.lapseOne(cost, actor, reason);
    }
  }

  /**
   * Cancels one cost, locked, that `reason` ends, and gives back what was paid for it: the cost as
   * it ends, cancelled or refunding.
   */
  async lapseOne(cost: Cost, actor: EventActor, reason: CostLapseReason): Promise<Cost> {
    const { canceller, events, clock } = this.#deps;
    const ended = await canceller.cancel(cost, lapsedCost(cost, reason, clock.now()), {
      rule: reason,
    });
    await events.record({
      type: 'cost.cancelled',
      projectId: cost.projectId,
      actor,
      audience: { kind: 'members' },
      payload: {
        costId: cost.id,
        version: cost.version,
        lapseReason: reason,
        status: ended.status,
      },
    });
    return ended;
  }
}
