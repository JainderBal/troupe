import type { PaymentEvent, Payments } from '../ports/payments.js';

/**
 * The payment provider in tests: it makes no call to Stripe, and answers from what the test put
 * in it.
 */
export class FakePayments implements Payments {
  readonly provider = 'fake';
  /** The events the provider keeps, by id, as `retrieveEvent` reads them back. */
  readonly events = new Map<string, PaymentEvent>();
  /** What `retrieveEvent` was asked for, in order. */
  readonly retrieved: { readonly eventId: string; readonly account: string | null }[] = [];

  retrieveEvent(eventId: string, account: string | null): Promise<PaymentEvent | null> {
    this.retrieved.push({ eventId, account });
    const event = this.events.get(eventId);
    // An event is found only where it happened: on the platform, or on its connected account.
    return Promise.resolve(event !== undefined && event.account === account ? event : null);
  }
}

/** A test-mode event, for `FakePayments.events` and signed deliveries. */
export function paymentEvent(overrides: Partial<PaymentEvent> = {}): PaymentEvent {
  const id = overrides.id ?? 'evt_test_1';
  const type = overrides.type ?? 'checkout.session.completed';
  const account = overrides.account ?? null;
  const livemode = overrides.livemode ?? false;
  const createdAt = overrides.createdAt ?? new Date('2026-12-09T10:00:00.000Z');
  return {
    id,
    type,
    account,
    livemode,
    createdAt,
    payload: overrides.payload ?? {
      id,
      object: 'event',
      type,
      ...(account === null ? {} : { account }),
      livemode,
      created: Math.floor(createdAt.getTime() / 1000),
      api_version: '2026-11-18.endive',
      data: { object: { id: 'cs_test_1', object: 'checkout.session' } },
    },
  };
}
