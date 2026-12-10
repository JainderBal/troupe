import { beforeEach, describe, expect, it } from 'vitest';
import { paymentMetadata } from '../domain/ledger.js';
import type { Actor } from '../domain/users.js';
import { MemoryJobQueue } from '../infra/memory-job-queue.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { stubJobServices } from '../testing/jobs.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { FakePayments } from '../testing/payments.js';
import { createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { registerJobs } from './definition.js';
import { queueSpecs } from './index.js';
import { reconcileLedgerJob, recordFeeJob } from './ledger.js';

describe('the ledger jobs', () => {
  let clock: FixedClock;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  let stripe: FakePayments;
  let ada: Actor;
  let projectId: string;

  beforeEach(async () => {
    clock = new FixedClock('2026-12-09T10:00:00.000Z');
    const logger = new MemoryLogger();
    const ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    stripe = new FakePayments();
    memory = createMemoryProjects(identity, { clock, ids, logger }, { payments: stripe });
    const result = await identity.identity.authenticate(new Headers(signedInAs('ada')));
    if (!result.ok) throw new Error('could not sign ada in');
    ada = result.actor;
    ({
      project: { id: projectId },
    } = await memory.projects.create(ada, { title: 'Spring launch' }));
  });

  function pay(feeCents: number | null) {
    return stripe.pay({
      amountCents: 2_500,
      feeCents,
      createdAt: clock.now(),
      metadata: paymentMetadata({
        projectId,
        kind: 'sale',
        sourceKey: 'own_channels',
        originId: null,
        refCode: null,
      }),
    });
  }

  async function status() {
    const [income] = (await memory.ledger.listIncome(ada, projectId)).items;
    return income?.status;
  }

  describe('recordFeeJob', () => {
    it('looks again for about eight and a half hours before it gives up', () => {
      const [spec] = queueSpecs([recordFeeJob]);
      expect(spec).toMatchObject({ name: 'ledger.fee', attempts: 10 });
      // The pause before each retry doubles: 60 s, 120 s…
      const pauses = Array.from(
        { length: 9 },
        (_, retry) => (spec?.retryDelaySeconds ?? 0) * 2 ** retry,
      );
      expect(pauses.reduce((sum, pause) => sum + pause, 0) / 3_600).toBeCloseTo(8.5, 1);
    });

    it("reads a payment's fee once Stripe has settled it", async () => {
      await registerJobs(
        memory.ledgerJobs,
        [recordFeeJob],
        stubJobServices({ ledger: memory.ledger }),
      );
      const paid = pay(null);
      await memory.ledger.recordPayment(paid.id);
      expect(await status()).toBe('pending_fee');

      clock.advance({ seconds: 30 });
      expect(await memory.ledgerJobs.drain()).toEqual({ completed: 0, retried: 1, failed: 0 });
      expect(memory.ledgerJobs.jobs[0]?.lastError).toContain(`Stripe hasn't settled`);

      stripe.settle(paid.charge!.id, 103);
      clock.advance({ minutes: 1 });
      expect(await memory.ledgerJobs.drain()).toEqual({ completed: 1, retried: 0, failed: 0 });
      expect(await status()).toBe('recorded');
    });

    it('fails a malformed payload at once, without retrying', async () => {
      const jobs = new MemoryJobQueue({
        clock,
        ids: new SequentialIds(),
        logger: new MemoryLogger(),
        queues: queueSpecs([recordFeeJob]),
      });
      await registerJobs(jobs, [recordFeeJob], stubJobServices({ ledger: memory.ledger }));

      await jobs.enqueue('ledger.fee', { chargeId: 'pi_test_1' });

      expect(await jobs.drain()).toEqual({ completed: 0, retried: 0, failed: 1 });
    });
  });

  describe('reconcileLedgerJob', () => {
    it('compares the ledger with Stripe once a day, and is not retried', async () => {
      const [spec] = queueSpecs([reconcileLedgerJob]);
      expect(spec).toMatchObject({ name: 'ledger.reconcile', attempts: 1 });
      expect(reconcileLedgerJob.cron).toBe('23 4 * * *');

      const jobs = new MemoryJobQueue({
        clock,
        ids: new SequentialIds(),
        logger: new MemoryLogger(),
        queues: queueSpecs([reconcileLedgerJob]),
      });
      await registerJobs(
        jobs,
        [reconcileLedgerJob],
        stubJobServices({ reconciliations: memory.reconciliations }),
      );
      pay(103);

      await jobs.enqueue('ledger.reconcile', {});
      expect(await jobs.drain()).toEqual({ completed: 1, retried: 0, failed: 0 });

      expect(await status()).toBe('recorded');
      expect((await memory.reconciliations.list(ada, projectId)).items).toMatchObject([
        { requestedBy: null, checked: 1, recorded: 1 },
      ]);
    });
  });
});
