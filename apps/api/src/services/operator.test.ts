import { beforeEach, describe, expect, it } from 'vitest';
import type { Transfer } from '../domain/payouts.js';
import { MemoryJobQueue } from '../infra/memory-job-queue.js';
import type { TransferRecord } from '../ports/payments.js';
import { NO_TELEMETRY, type Telemetry, type TelemetryAttributes } from '../ports/telemetry.js';
import { MemoryAgentToolCallRepository } from '../repositories/memory/agent-tool-calls.js';
import { MemoryCostRepository } from '../repositories/memory/costs.js';
import { MemoryReconciliationRepository } from '../repositories/memory/ledger.js';
import { MemoryOutboxRepository } from '../repositories/memory/outbox.js';
import {
  MemoryPayoutRepository,
  MemoryTransferRepository,
} from '../repositories/memory/payouts.js';
import { MemoryPledgeRepository } from '../repositories/memory/pledges.js';
import { MemorySettleUpRepository } from '../repositories/memory/settle-ups.js';
import { MemoryStripeEventRepository } from '../repositories/memory/stripe-events.js';
import { MemoryTable } from '../repositories/memory/table.js';
import { createMemoryEmail } from '../testing/email.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { compareTransfer, OPS_ALERT_QUEUE, OperatorService } from './operator.js';

const OPS_EMAIL = 'ops@dev.troupe.localhost';
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

/** Records the gauges it is given, by name and attributes. */
class RecordingTelemetry implements Telemetry {
  readonly gauges = new Map<string, number>();
  span = NO_TELEMETRY.span;
  traceParent = () => null;
  traceId = () => null;
  count = () => undefined;
  record = () => undefined;
  gauge(metric: string, value: number, attributes: TelemetryAttributes = {}): void {
    const labels = Object.entries(attributes).map(([key, label]) => `${key}=${String(label)}`);
    this.gauges.set([metric, ...labels].join(' '), value);
  }
}

function setup(options: { opsEmail?: string | null; transfers?: TransferRecord[] | null } = {}) {
  const clock = new FixedClock('2026-12-10T12:00:00.000Z');
  const ids = new SequentialIds();
  const logger = new MemoryLogger();
  const mail = createMemoryEmail({ clock, ids, logger });
  const { store, unitOfWork } = mail;
  const jobs = new MemoryJobQueue({
    clock,
    ids: new SequentialIds(),
    logger,
    unitOfWork,
    queues: [
      { name: OPS_ALERT_QUEUE, attempts: 3, retryDelaySeconds: 60, timeoutSeconds: 60 },
      { name: 'email.send', attempts: 1, retryDelaySeconds: 1, timeoutSeconds: 60 },
    ],
  });
  const telemetry = new RecordingTelemetry();
  const stripeEvents = new MemoryStripeEventRepository(store, unitOfWork);
  const transfers = new MemoryTransferRepository(store, unitOfWork);
  const replays: string[] = [];
  const retrieved = options.transfers === undefined ? [] : options.transfers;
  const operator = new OperatorService({
    unitOfWork,
    outbox: new MemoryOutboxRepository(store, unitOfWork),
    jobs,
    stripeEvents,
    payouts: new MemoryPayoutRepository(store, unitOfWork),
    transfers,
    pledges: new MemoryPledgeRepository(store, unitOfWork),
    costs: new MemoryCostRepository(store, unitOfWork),
    settleUps: new MemorySettleUpRepository(store, unitOfWork),
    emails: mail.emails,
    suppressions: mail.suppressions,
    agentToolCalls: new MemoryAgentToolCallRepository(store),
    reconciliations: new MemoryReconciliationRepository(store),
    payments:
      retrieved === null
        ? null
        : ({
            retrieveTransfer: (id: string) =>
              Promise.resolve(retrieved.find((record) => record.id === id) ?? null),
          } as never),
    relay: {
      replay: (eventId) => {
        replays.push(eventId);
        return Promise.resolve({
          eventId,
          type: 'task.created',
          sent: ['activity'],
          processed: [],
        });
      },
    },
    email: mail.email,
    telemetry,
    clock,
    logger,
    opsEmail: options.opsEmail === undefined ? OPS_EMAIL : options.opsEmail,
  });
  const transferRows = new MemoryTable<Transfer>(store, 'transfers');
  return { clock, logger, mail, jobs, telemetry, stripeEvents, transferRows, operator, replays };
}

function transfer(changes: Partial<Transfer> = {}): Transfer {
  const at = new Date('2026-12-07T12:00:00.000Z');
  return {
    id: '00000000-0000-7000-8000-00000000a001',
    payoutId: '00000000-0000-7000-8000-00000000b001',
    projectId: '00000000-0000-7000-8000-00000000c001',
    userId: '00000000-0000-7000-8000-00000000d001',
    membershipId: '00000000-0000-7000-8000-00000000e001',
    amountCents: 12_500,
    costRepaidCents: 0,
    currency: 'usd',
    status: 'held',
    stripeTransferId: null,
    reversedCents: 0,
    lastError: null,
    sendingAt: null,
    heldRemindedAt: null,
    sentAt: null,
    createdAt: at,
    updatedAt: at,
    ...changes,
  };
}

function stripeTransfer(changes: Partial<TransferRecord> = {}): TransferRecord {
  return {
    id: 'tr_sent',
    amountCents: 12_500,
    currency: 'usd',
    balanceTransactionId: 'txn_sent',
    metadata: {},
    createdAt: new Date('2026-12-10T09:00:00.000Z'),
    amountReversedCents: 0,
    reversals: [],
    ...changes,
  };
}

describe('OperatorService', () => {
  let t: ReturnType<typeof setup>;

  beforeEach(() => {
    t = setup();
  });

  async function stuckWebhook(receivedAt: Date) {
    await t.mail.unitOfWork.run(() =>
      t.stripeEvents.insert({
        id: 'evt_stuck',
        endpoint: 'platform',
        type: 'checkout.session.completed',
        account: null,
        payload: {},
        createdAt: receivedAt,
        receivedAt,
      }),
    );
  }

  it('reports a stuck webhook and a held transfer, and the alerts they fire', async () => {
    await stuckWebhook(new Date(t.clock.now().getTime() - 2 * HOUR));
    t.transferRows.insert(transfer({ createdAt: new Date(t.clock.now().getTime() - 15 * DAY) }));

    const status = await t.operator.status();

    expect(status.webhooks).toEqual({
      pending: { count: 1, oldestAt: new Date('2026-12-10T10:00:00.000Z') },
      failed: 0,
    });
    expect(status.transfers).toEqual({
      held: { count: 1, oldestAt: new Date('2026-11-25T12:00:00.000Z') },
      failed: 0,
    });
    expect(status.outbox).toEqual({ count: 0, oldestAt: null });
    expect(status.failedJobs).toEqual({ total: 0, byQueue: [], latest: [] });
  });

  it('records gauges and emails each alert once a day', async () => {
    await stuckWebhook(new Date(t.clock.now().getTime() - 2 * HOUR));

    const firing = await t.operator.watch();
    await t.operator.watch();

    expect(firing.map((alert) => alert.id)).toEqual(['webhooks_stuck']);
    expect(t.telemetry.gauges.get('troupe.webhooks.pending')).toBe(1);
    expect(t.telemetry.gauges.get('troupe.webhooks.lag')).toBe(2 * 60 * 60);
    expect(t.telemetry.gauges.get('troupe.transfers.held')).toBe(0);
    expect(t.logger.find('alert')).toMatchObject({
      fields: { alert: 'webhooks_stuck', runbook: 'docs/runbooks/webhook-failures.md' },
    });
    const alerts = t.jobs.jobs.filter((job) => job.name === OPS_ALERT_QUEUE);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.payload).toEqual({
      alert: 'webhooks_stuck',
      detail: '1 event waiting, the oldest for 2 hours.',
    });

    t.clock.advance({ days: 1 });
    await t.operator.watch();
    expect(t.jobs.jobs.filter((job) => job.name === OPS_ALERT_QUEUE)).toHaveLength(2);
  });

  it('only logs alerts without OPS_EMAIL', async () => {
    t = setup({ opsEmail: null });
    await stuckWebhook(new Date(t.clock.now().getTime() - 2 * HOUR));

    expect(await t.operator.watch()).toHaveLength(1);
    expect(t.jobs.jobs).toEqual([]);
    await t.operator.sendAlert('webhooks_stuck', 'Nothing.');
    expect(await t.mail.emails.listRecent(10)).toEqual([]);
  });

  it('reports a queue whose jobs stopped failing as 0', async () => {
    const failing = setup();
    const queue = failing.jobs;
    await queue.work(OPS_ALERT_QUEUE, () => Promise.reject(new Error('down')));
    await queue.enqueue(OPS_ALERT_QUEUE, { alert: 'jobs_failed', detail: 'x' });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await queue.drain();
      failing.clock.advance({ minutes: 10 });
    }
    await failing.operator.watch();
    expect(failing.telemetry.gauges.get(`troupe.jobs.failed queue=${OPS_ALERT_QUEUE}`)).toBe(1);

    failing.clock.advance({ days: 2 });
    await failing.operator.watch();
    expect(failing.telemetry.gauges.get(`troupe.jobs.failed queue=${OPS_ALERT_QUEUE}`)).toBe(0);
  });

  it('emails an alert with its runbook', async () => {
    await t.operator.sendAlert('transfers_stuck', '1 transfer failed.');

    const [sent] = await t.mail.emails.listRecent(10);
    expect(sent).toMatchObject({ template: 'ops-alert', to: OPS_EMAIL });
    expect(sent?.subject).toBe('Troupe alert: Transfers are stuck');
    expect(sent?.text).toContain('1 transfer failed.');
    expect(sent?.text).toContain('docs/runbooks/stuck-transfers.md');
  });

  it("checks the day's transfers against Stripe and emails the report", async () => {
    t = setup({
      transfers: [stripeTransfer(), stripeTransfer({ id: 'tr_short', amountCents: 100 })],
    });
    const sentAt = new Date('2026-12-10T09:00:00.000Z');
    t.transferRows.insert(
      transfer({ status: 'sent', stripeTransferId: 'tr_sent', sentAt, updatedAt: sentAt }),
    );
    t.transferRows.insert(
      transfer({
        id: '00000000-0000-7000-8000-00000000a002',
        status: 'sent',
        stripeTransferId: 'tr_short',
        sentAt,
        updatedAt: sentAt,
      }),
    );
    t.transferRows.insert(
      transfer({
        id: '00000000-0000-7000-8000-00000000a003',
        status: 'sent',
        stripeTransferId: 'tr_gone',
        sentAt,
        updatedAt: sentAt,
      }),
    );
    t.transferRows.insert(transfer({ id: '00000000-0000-7000-8000-00000000a004' }));

    const check = await t.operator.moneyCheck();

    expect(check.transfers?.checked).toBe(3);
    expect(check.transfers?.problems.map((problem) => problem.problem)).toEqual([
      'amount_differs',
      'missing',
    ]);
    expect(check.held.count).toBe(1);
    expect(check.toLookAt).toBe(2);
    const [report] = await t.mail.emails.listRecent(10);
    expect(report?.subject).toBe('Troupe money check for 2026-12-10: 2 to look at');
    expect(report?.text).toContain('Stripe has no transfer tr_gone.');
  });

  it('checks no transfers without Stripe, and says so', async () => {
    t = setup({ transfers: null });

    const check = await t.operator.moneyCheck();

    expect(check.transfers).toBeNull();
    expect(check.toLookAt).toBe(0);
    const [report] = await t.mail.emails.listRecent(10);
    expect(report?.subject).toBe('Troupe money check for 2026-12-10: all clear');
    expect(report?.text).toContain('Transfers: not checked, Stripe is off.');
  });

  it('runs failed jobs and replays events for the CLI', async () => {
    expect(await t.operator.retryJob('00000000-0000-7000-8000-000000000999')).toBe(false);
    expect(await t.operator.replayEvent('00000000-0000-7000-8000-000000000123')).toMatchObject({
      sent: ['activity'],
    });
    expect(t.replays).toEqual(['00000000-0000-7000-8000-000000000123']);
  });
});

describe('compareTransfer', () => {
  const sent = { id: 'transfer-1', amountCents: 5_000, currency: 'usd' as const, reversedCents: 0 };
  const record = { amountCents: 5_000, currency: 'usd', amountReversedCents: 0 };

  it('agrees when Stripe has the same amount, currency and reversals', () => {
    expect(compareTransfer(sent, 'tr_1', record)).toBeNull();
  });

  it('says what differs', () => {
    expect(compareTransfer(sent, 'tr_1', null)?.problem).toBe('missing');
    expect(compareTransfer(sent, 'tr_1', { ...record, currency: 'eur' })?.problem).toBe(
      'amount_differs',
    );
    expect(compareTransfer(sent, 'tr_1', { ...record, amountReversedCents: 5_000 })).toEqual({
      transferId: 'transfer-1',
      stripeTransferId: 'tr_1',
      problem: 'reversals_differ',
      detail: 'Troupe has 0 reversed; Stripe has 5000.',
    });
  });
});
