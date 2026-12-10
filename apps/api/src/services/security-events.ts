import type { DomainEvent } from '../domain/events.js';
import { type Page, pageRequest, timeCursor, timePosition, toPage } from '../domain/pagination.js';
import { type SecurityEvent, securityEventOf } from '../domain/security-events.js';
import type { Actor, User } from '../domain/users.js';
import type { Logger } from '../ports/logger.js';
import type { SecurityEventRepository } from '../repositories/security-events.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { UserRepository } from '../repositories/users.js';
import type { RecordOutcome } from './activity.js';

export interface SecurityEventServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly securityEvents: SecurityEventRepository;
  /** Who did each thing, to name them by. */
  readonly users: Pick<UserRepository, 'getMany'>;
  readonly logger: Logger;
}

/** An entry with the person who acted, to name them by. */
export interface SecurityEventView {
  readonly event: SecurityEvent;
  /** Null only for an account that no longer exists; a deleted one is named "Deleted user". */
  readonly actor: User | null;
}

export interface SecurityEventPageInput {
  readonly cursor?: string | null;
  readonly limit?: number;
}

/**
 * People's security logs (#57): what happened to each person's agent tokens and payout account,
 * the approvals they gave that move money or end a project, and changes to their role, so they
 * can spot what they didn't do. The security events consumer keeps each event, once, in the log
 * of the person it concerns; each person reads only their own.
 */
export class SecurityEventService {
  readonly #deps: SecurityEventServiceDeps;

  constructor(deps: SecurityEventServiceDeps) {
    this.#deps = deps;
  }

  /**
   * Keeps an event in its person's log, once however often it is delivered. Runs in the
   * consumer's unit of work. Any other event is skipped.
   */
  async record(event: DomainEvent): Promise<RecordOutcome> {
    const entry = securityEventOf(event);
    if (entry === null) return 'skipped';
    return (await this.#deps.securityEvents.insert(entry)) ? 'recorded' : 'duplicate';
  }

  /**
   * A page of the actor's own log, newest first.
   *
   * @throws Validation `invalid_cursor`
   */
  async list(actor: Actor, input: SecurityEventPageInput): Promise<Page<SecurityEventView>> {
    const { securityEvents, users } = this.#deps;
    const { limit, after } = pageRequest(input);
    const rows = await securityEvents.listOf(actor.userId, {
      after: after === null ? null : timePosition(after),
      limit,
    });
    const people = await users.getMany([...new Set(rows.map(({ actorId }) => actorId))]);
    const byId = new Map(people.map((person) => [person.id, person]));
    return toPage(
      rows.map((event) => ({ event, actor: byId.get(event.actorId) ?? null })),
      limit,
      ({ event }) => timeCursor({ createdAt: event.occurredAt, id: event.id }),
    );
  }

  /** Forgets a deleted account's log (§13). @returns how many entries there were */
  async forgetUser(userId: string): Promise<number> {
    const { unitOfWork, securityEvents, logger } = this.#deps;
    const deleted = await unitOfWork.run(() => securityEvents.deleteOf(userId));
    if (deleted > 0) logger.info({ userId, deleted }, 'security events deleted');
    return deleted;
  }
}
