import { type CostLapseReason, costLapses, lapsedCost } from '../domain/costs.js';
import type { EventActor } from '../domain/events.js';
import type { Clock } from '../ports/clock.js';
import type { CostRepository } from '../repositories/costs.js';
import type { ContributionCanceller } from './contributions.js';
import type { EventRecorder } from './events.js';

export interface CostLapserDeps {
  readonly costs: CostRepository;
  /** Stops asking for the shares of a cost that lapses (#43). */
  readonly canceller: ContributionCanceller;
  readonly events: EventRecorder;
  readonly clock: Clock;
}

/**
 * Cancels a project's shared costs (#42) that a change leaves without the team's agreement: when
 * someone joins or leaves the work, every cost not yet released, as each asked the team as it was;
 * when the project is cancelled, every one too; when it is completed, the open ones, which no one
 * can approve any more. In the caller's unit, under the project's lock; memberships, agreements,
 * the lifecycle and cancelling a funded project call it.
 */
export class CostLapser {
  readonly #deps: CostLapserDeps;

  constructor(deps: CostLapserDeps) {
    this.#deps = deps;
  }

  async lapse(projectId: string, actor: EventActor, reason: CostLapseReason): Promise<void> {
    const { costs, canceller, events, clock } = this.#deps;
    const now = clock.now();
    for (const cost of await costs.unreleased(projectId, { forUpdate: true })) {
      if (!costLapses(cost, reason)) continue;
      const lapsed = lapsedCost(cost, reason, now);
      await costs.update(lapsed);
      await canceller.cancel(lapsed, now);
      await events.record({
        type: 'cost.cancelled',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: { costId: cost.id, version: cost.version, lapseReason: reason },
      });
    }
  }
}
