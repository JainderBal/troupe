import { beforeEach, describe, expect, it } from 'vitest';
import type {
  NewStripeEvent,
  StripeEventRepository,
} from '../../src/repositories/stripe-events.js';
import type { UnitOfWork } from '../../src/repositories/unit-of-work.js';

export interface StripeEventHarness {
  readonly stripeEvents: StripeEventRepository;
  readonly unitOfWork: UnitOfWork;
}

/** The contract every store of Stripe events (#36) passes, each test on an empty one. */
export function stripeEventContract(name: string, create: () => Promise<StripeEventHarness>): void {
  describe(`StripeEventRepository contract (${name})`, () => {
    let harness: StripeEventHarness;
    let stripeEvents: StripeEventRepository;
    const at = new Date('2026-12-09T10:00:00.000Z');
    const minutes = (n: number) => new Date(at.getTime() + n * 60_000);
    const days = (n: number) => minutes(n * 24 * 60);

    beforeEach(async () => {
      harness = await create();
      ({ stripeEvents } = harness);
    });

    function event(overrides: Partial<NewStripeEvent> = {}): NewStripeEvent {
      const id = overrides.id ?? 'evt_test_1';
      return {
        id,
        endpoint: 'platform',
        type: 'checkout.session.completed',
        account: null,
        payload: {
          id,
          object: 'event',
          data: { object: { id: 'cs_test_1', customer_details: { email: 'ada@example.com' } } },
        },
        createdAt: minutes(-1),
        receivedAt: at,
        ...overrides,
      };
    }

    const insert = (created: NewStripeEvent) =>
      harness.unitOfWork.run(() => stripeEvents.insert(created));

    it('keeps an event once, pending, as Stripe sent it', async () => {
      const first = event();

      expect(await insert(first)).toBe(true);
      expect(await insert({ ...first, receivedAt: minutes(5), payload: {} })).toBe(false);

      expect(await stripeEvents.get(first.id)).toEqual({
        ...first,
        status: 'pending',
        attempts: 0,
        lastError: null,
        processedAt: null,
      });
      expect(await stripeEvents.get('evt_test_2')).toBeNull();
    });

    it("keeps a connected account's event with its account", async () => {
      const onAccount = event({ id: 'evt_test_3', endpoint: 'connect', account: 'acct_1Test' });

      await insert(onAccount);

      expect(await stripeEvents.get(onAccount.id)).toMatchObject({
        endpoint: 'connect',
        account: 'acct_1Test',
      });
    });

    it('stores nothing outside a unit, nor when the unit rolls back', async () => {
      await expect(stripeEvents.insert(event())).rejects.toThrow();
      await expect(
        harness.unitOfWork.run(async () => {
          await stripeEvents.insert(event());
          throw new Error('rolled back');
        }),
      ).rejects.toThrow('rolled back');

      expect(await stripeEvents.get('evt_test_1')).toBeNull();
    });

    it('counts each attempt, keeping the last error after a success', async () => {
      await insert(event());

      await stripeEvents.recordAttempt('evt_test_1', {
        status: 'failed',
        error: 'The ledger was locked.',
        final: false,
      });
      expect(await stripeEvents.get('evt_test_1')).toMatchObject({
        status: 'pending',
        attempts: 1,
        lastError: 'The ledger was locked.',
        processedAt: null,
      });

      await stripeEvents.recordAttempt('evt_test_1', { status: 'processed', at: minutes(2) });
      expect(await stripeEvents.get('evt_test_1')).toMatchObject({
        status: 'processed',
        attempts: 2,
        lastError: 'The ledger was locked.',
        processedAt: minutes(2),
      });

      // A replay that fails leaves it failed, with when it was processed before.
      await stripeEvents.recordAttempt('evt_test_1', {
        status: 'failed',
        error: 'Stripe was down.',
        final: true,
      });
      expect(await stripeEvents.get('evt_test_1')).toMatchObject({
        status: 'failed',
        attempts: 3,
        lastError: 'Stripe was down.',
        processedAt: minutes(2),
      });
    });

    it('ignores an event, and records nothing for one it does not have', async () => {
      await insert(event());

      await stripeEvents.recordAttempt('evt_test_1', { status: 'ignored', at: minutes(1) });
      await stripeEvents.recordAttempt('evt_test_9', { status: 'ignored', at: minutes(1) });

      expect(await stripeEvents.get('evt_test_1')).toMatchObject({
        status: 'ignored',
        attempts: 1,
        processedAt: minutes(1),
      });
      expect(await stripeEvents.get('evt_test_9')).toBeNull();
    });

    it('purges events processed or ignored before the cutoff, and keeps the rest', async () => {
      const ids = ['evt_old_processed', 'evt_old_ignored', 'evt_recent', 'evt_failed', 'evt_new'];
      for (const id of ids) await insert(event({ id }));
      await stripeEvents.recordAttempt('evt_old_processed', { status: 'processed', at: at });
      await stripeEvents.recordAttempt('evt_old_ignored', { status: 'ignored', at: at });
      await stripeEvents.recordAttempt('evt_recent', { status: 'processed', at: days(30) });
      await stripeEvents.recordAttempt('evt_failed', {
        status: 'failed',
        error: 'Stripe was down.',
        final: true,
      });

      expect(await stripeEvents.purgeFinishedBefore(days(30))).toBe(2);

      for (const id of ['evt_old_processed', 'evt_old_ignored']) {
        expect(await stripeEvents.get(id)).toBeNull();
      }
      for (const id of ['evt_recent', 'evt_failed', 'evt_new']) {
        expect(await stripeEvents.get(id)).not.toBeNull();
      }
    });

    it('counts the events still waiting, since the oldest arrived, and those that failed (#59)', async () => {
      expect(await stripeEvents.backlog()).toEqual({
        pending: { count: 0, oldestAt: null },
        failed: 0,
      });
      await insert(event({ id: 'evt_late', receivedAt: minutes(10) }));
      await insert(event({ id: 'evt_early', receivedAt: minutes(-30) }));
      await insert(event({ id: 'evt_retrying', receivedAt: minutes(5) }));
      await insert(event({ id: 'evt_done', receivedAt: minutes(-60) }));
      await insert(event({ id: 'evt_failed', receivedAt: minutes(-90) }));
      await stripeEvents.recordAttempt('evt_retrying', {
        status: 'failed',
        error: 'The ledger was locked.',
        final: false,
      });
      await stripeEvents.recordAttempt('evt_done', { status: 'processed', at: minutes(1) });
      await stripeEvents.recordAttempt('evt_failed', {
        status: 'failed',
        error: 'Stripe was down.',
        final: true,
      });

      expect(await stripeEvents.backlog()).toEqual({
        pending: { count: 3, oldestAt: minutes(-30) },
        failed: 1,
      });
    });
  });
}
