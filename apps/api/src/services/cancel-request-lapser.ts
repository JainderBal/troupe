import { type LapseReason, lapsedRequest } from '../domain/cancel-requests.js';
import type { EventActor } from '../domain/events.js';
import type { Clock } from '../ports/clock.js';
import type { CancelRequestRepository } from '../repositories/cancel-requests.js';
import type { EventRecorder } from './events.js';

export interface CancelRequestLapserDeps {
  readonly cancelRequests: CancelRequestRepository;
  readonly events: EventRecorder;
  readonly clock: Clock;
}

/**
 * Lapses a project's open cancel request (#99), which asks the team as it was: when someone joins
 * or leaves the work, or the project ends another way. In the caller's unit, under the project's
 * lock; memberships, agreements and the lifecycle call it.
 */
export class CancelRequestLapser {
  readonly #deps: CancelRequestLapserDeps;

  constructor(deps: CancelRequestLapserDeps) {
    this.#deps = deps;
  }

  async lapseOpen(projectId: string, actor: EventActor, reason: LapseReason): Promise<void> {
    const { cancelRequests, events, clock } = this.#deps;
    const open = await cancelRequests.open(projectId, { forUpdate: true });
    if (open === null) return;
    await cancelRequests.update(lapsedRequest(open, reason, clock.now()));
    await events.record({
      type: 'project.cancel_lapsed',
      projectId,
      actor,
      audience: { kind: 'members' },
      payload: { requestId: open.id, reason },
    });
  }
}
