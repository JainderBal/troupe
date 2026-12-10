import { InvalidState, NotFound } from '../domain/errors.js';
import { stripeEventError } from '../domain/stripe-events.js';
import type { Clock } from '../ports/clock.js';
import type { Logger } from '../ports/logger.js';
import type { Payments } from '../ports/payments.js';
import type { StoredStripeEvent, StripeEventRepository } from '../repositories/stripe-events.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';

/** The job that runs a stored event's handlers. */
export const STRIPE_EVENT_QUEUE = 'stripe.event';

/**
 * What a feature does with the Stripe events of some types (#37 onwards). It must be safe to run
 * twice and in any order: it re-reads the state of what the event is about, from the payload or
 * from Stripe, before acting, and it never calls Stripe inside a unit of work.
 */
export interface StripeEventHandler {
  /** For logs and errors, such as `payout-accounts`. */
  readonly name: string;
  /** The event types it handles, such as `account.updated`. */
  readonly types: readonly string[];
  /** Throws to fail the attempt, which is retried. */
  handle(event: StoredStripeEvent): Promise<void>;
}

export interface StripeEventServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly stripeEvents: StripeEventRepository;
  /** Null without a Stripe key: a replay then can't fetch an event Troupe doesn't have. */
  readonly payments: Payments | null;
  /** Every feature's handlers. An event no handler takes is ignored. */
  readonly handlers: readonly StripeEventHandler[];
  readonly clock: Clock;
  readonly logger: Logger;
}

/**
 * Stripe's events (#36). The job runs the handlers of a stored event's type, outside any unit,
 * and retries them with backoff until they succeed or its attempts run out. Operators can replay
 * an event.
 */
export class StripeEventService {
  readonly #deps: StripeEventServiceDeps;

  constructor(deps: StripeEventServiceDeps) {
    this.#deps = deps;
  }

  /**
   * Runs the handlers of a stored event; the job calls it. An event that is missing (purged) or
   * no longer pending is left alone. When a handler throws, the attempt is recorded with its
   * error, `failed` on the `lastAttempt`, and the error is rethrown so the job retries.
   */
  async dispatch(
    eventId: string,
    { lastAttempt }: { readonly lastAttempt: boolean },
  ): Promise<void> {
    this.#outsideUnit('dispatch');
    const event = await this.#deps.stripeEvents.get(eventId);
    if (event === null) {
      this.#deps.logger.warn({ eventId }, 'stripe event skipped: not stored');
      return;
    }
    if (event.status !== 'pending') return;
    await this.#run(event, lastAttempt);
  }

  /**
   * Runs an event's handlers again, whatever its status, for an operator
   * (`pnpm stripe:replay`). An event Troupe doesn't have is read back from Stripe, on the platform
   * or the connected `account`, and stored first. A replay is a last attempt: when a handler
   * throws, the event is failed, so the job leaves it to the operator, and the error is rethrown.
   *
   * @throws NotFound `stripe_event_not_found` when neither Troupe nor Stripe has it.
   * @throws InvalidState `stripe_off` when Troupe would have to ask Stripe without a key, and
   * `stripe_livemode` for a live-mode event.
   */
  async replay(eventId: string, account: string | null = null): Promise<StoredStripeEvent> {
    this.#outsideUnit('replay');
    const event =
      (await this.#deps.stripeEvents.get(eventId)) ?? (await this.#fetch(eventId, account));
    await this.#run(event, true);
    return (await this.#deps.stripeEvents.get(eventId)) ?? event;
  }

  /** Runs the handlers of `event`'s type, and records the attempt. */
  async #run(event: StoredStripeEvent, final: boolean): Promise<void> {
    const { stripeEvents, handlers, clock, logger } = this.#deps;
    const fields = { eventId: event.id, type: event.type, endpoint: event.endpoint };
    const taking = handlers.filter((handler) => handler.types.includes(event.type));
    if (taking.length === 0) {
      await stripeEvents.recordAttempt(event.id, { status: 'ignored', at: clock.now() });
      logger.info(fields, 'stripe event ignored');
      return;
    }
    for (const handler of taking) {
      try {
        await handler.handle(event);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await stripeEvents.recordAttempt(event.id, {
          status: 'failed',
          error: stripeEventError(`${handler.name}: ${message}`),
          final,
        });
        logger.warn({ ...fields, handler: handler.name, final }, 'stripe event handler failed');
        throw error;
      }
    }
    await stripeEvents.recordAttempt(event.id, { status: 'processed', at: clock.now() });
    logger.info({ ...fields, handlers: taking.map(({ name }) => name) }, 'stripe event processed');
  }

  /** Reads an event Troupe doesn't have back from Stripe, and stores it. */
  async #fetch(eventId: string, account: string | null): Promise<StoredStripeEvent> {
    const { payments, unitOfWork, stripeEvents, clock } = this.#deps;
    if (payments === null) {
      throw new InvalidState(
        'stripe_off',
        `Troupe has no event ${eventId}, and can't ask Stripe for it: STRIPE_SECRET_KEY is not set.`,
      );
    }
    const fetched = await payments.retrieveEvent(eventId, account);
    if (fetched === null) {
      const where = account === null ? 'on the platform' : `on ${account}`;
      throw new NotFound(
        'stripe_event_not_found',
        `Neither Troupe nor Stripe has event ${eventId} ${where}.`,
      );
    }
    if (fetched.livemode) {
      throw new InvalidState(
        'stripe_livemode',
        `Event ${eventId} is from live mode, and Troupe runs in test mode only.`,
      );
    }
    await unitOfWork.run(() =>
      stripeEvents.insert({
        id: fetched.id,
        endpoint: fetched.account === null ? 'platform' : 'connect',
        type: fetched.type,
        account: fetched.account,
        payload: fetched.payload,
        createdAt: fetched.createdAt,
        receivedAt: clock.now(),
      }),
    );
    const stored = await stripeEvents.get(fetched.id);
    if (stored === null) throw new Error(`Event ${eventId} was stored, and is gone.`);
    return stored;
  }

  /** Handlers and Stripe calls run outside any unit, so none holds a lock while it waits. */
  #outsideUnit(method: string): void {
    if (this.#deps.unitOfWork.isActive()) {
      throw new Error(`StripeEventService.${method} runs handlers, so it runs outside a unit.`);
    }
  }
}
