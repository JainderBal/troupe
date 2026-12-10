import { SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { describe, expect, it } from 'vitest';
import { createRecordingTelemetry } from '../testing/telemetry.js';
import { traced } from './traced.js';

/** An adapter with a private field its methods need, like the Stripe adapter's client. */
class Adapter {
  readonly provider = 'stripe';
  readonly #secret = 'kept inside';

  createTransfer(cents: number): Promise<string> {
    return Promise.resolve(`${this.#secret}: ${cents}`);
  }

  refund(): Promise<never> {
    return Promise.reject(new Error('charge_already_refunded'));
  }
}

describe('traced', () => {
  it('makes every call a client span named for the service and the method', async () => {
    const { telemetry, spans } = createRecordingTelemetry();
    const stripe = traced(new Adapter(), 'stripe', telemetry);

    await expect(stripe.createTransfer(500)).resolves.toBe('kept inside: 500');
    await expect(stripe.refund()).rejects.toThrow('charge_already_refunded');

    expect(stripe.provider).toBe('stripe');
    const [transfer, refund] = spans();
    expect(transfer?.name).toBe('stripe.createTransfer');
    expect(transfer?.kind).toBe(SpanKind.CLIENT);
    expect(transfer?.attributes).toEqual({ 'troupe.service': 'stripe' });
    expect(refund?.name).toBe('stripe.refund');
    expect(refund?.status.code).toBe(SpanStatusCode.ERROR);
  });
});
