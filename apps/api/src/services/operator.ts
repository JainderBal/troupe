import type { Reconciliation } from '../domain/ledger.js';
import type { Transfer } from '../domain/payouts.js';
import {
  ALERTS,
  type AlertId,
  type Backlog,
  COST_DEADLINE_SOON_MS,
  type FiringAlert,
  firingAlerts,
  MAX_LISTED_FAILED_JOBS,
  MAX_CHECKED_TRANSFERS_A_DAY,
  type MoneyCheck,
  SETTLE_UP_OVERDUE_MS,
  STATUS_WINDOW_MS,
  type SystemStatus,
  type TransferProblem,
  waitedMs,
} from '../domain/system-status.js';
import type { Clock } from '../ports/clock.js';
import type { JobFailures, JobQueue } from '../ports/jobs.js';
import type { Logger } from '../ports/logger.js';
import type { Payments } from '../ports/payments.js';
import type { Telemetry } from '../ports/telemetry.js';
import type { AgentToolCallRepository } from '../repositories/agent-tool-calls.js';
import type { CostRepository } from '../repositories/costs.js';
import type { EmailRepository, EmailSuppressionRepository } from '../repositories/emails.js';
import type { ReconciliationRepository } from '../repositories/ledger.js';
import type { OutboxRepository } from '../repositories/outbox.js';
import type { PayoutRepository, TransferRepository } from '../repositories/payouts.js';
import type { PledgeRepository } from '../repositories/pledges.js';
import type { SettleUpRepository } from '../repositories/settle-ups.js';
import type { StripeEventRepository } from '../repositories/stripe-events.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { EmailService } from './email/email-service.js';
import { moneyCheckEmail, opsAlertEmail } from './email/operator.js';
import type { EventReplay, OutboxRelay } from './outbox-relay.js';

/** The job that emails one alert (#59), keyed by the alert and the day. */
export const OPS_ALERT_QUEUE = 'ops.alert';
/** The most transfers the daily money check reads back from Stripe. */
export const MAX_CHECKED_TRANSFERS = MAX_CHECKED_TRANSFERS_A_DAY;
/** More reconciliations than a day's sweep makes: one per project with payments. */
const MAX_RECONCILIATIONS = 5_000;

export interface OperatorServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly outbox: Pick<OutboxRepository, 'pending'>;
  readonly jobs: JobQueue & JobFailures;
  readonly stripeEvents: Pick<StripeEventRepository, 'backlog'>;
  readonly payouts: Pick<PayoutRepository, 'awaitingApproval'>;
  readonly transfers: Pick<TransferRepository, 'stuck' | 'sentSince'>;
  readonly pledges: Pick<PledgeRepository, 'countWithStatus'>;
  readonly costs: Pick<CostRepository, 'refunding' | 'countUnfundedBy'>;
  readonly settleUps: Pick<SettleUpRepository, 'countDeclaredBefore'>;
  readonly emails: Pick<EmailRepository, 'countFailedSince'>;
  readonly suppressions: Pick<EmailSuppressionRepository, 'countSince'>;
  readonly agentToolCalls: Pick<AgentToolCallRepository, 'statsSince'>;
  readonly reconciliations: Pick<ReconciliationRepository, 'since'>;
  /** Null without a Stripe key: the money check then reads nothing back from Stripe. */
  readonly payments: Payments | null;
  readonly relay: Pick<OutboxRelay, 'replay'>;
  readonly email: Pick<EmailService, 'queue'>;
  readonly telemetry: Telemetry;
  readonly clock: Clock;
  readonly logger: Logger;
  /** Who gets alerts and the money check (`OPS_EMAIL`); null to only log them. */
  readonly opsEmail: string | null;
}

/**
 * What an operator needs (#59), with no HTTP route: the status `pnpm ops:status` prints, the watch
 * job's gauges and alerts, the daily money check, and running a failed job or an event again. The
 * alerts and the report go to `OPS_EMAIL`; without it they are only logged.
 */
export class OperatorService {
  readonly #deps: OperatorServiceDeps;
  /** Queues this process reported failures for, so a queue that recovers is reported as 0. */
  readonly #failingQueues = new Set<string>();

  constructor(deps: OperatorServiceDeps) {
    this.#deps = deps;
  }

  /** Where things stand now. Reads only. */
  async status(): Promise<SystemStatus> {
    const d = this.#deps;
    const at = d.clock.now();
    const since = new Date(at.getTime() - STATUS_WINDOW_MS);
    const [
      outbox,
      failedJobs,
      webhooks,
      transfers,
      payoutsAwaitingApproval,
      pledgesPaymentFailed,
      refunding,
      costsUnfundedNearDeadline,
      settleUpsOverdue,
      failedEmails,
      bounced,
      toolCalls,
    ] = await Promise.all([
      d.outbox.pending(),
      d.jobs.failures(since, MAX_LISTED_FAILED_JOBS),
      d.stripeEvents.backlog(),
      d.transfers.stuck(),
      d.payouts.awaitingApproval(),
      d.pledges.countWithStatus('payment_failed'),
      d.costs.refunding(),
      d.costs.countUnfundedBy(new Date(at.getTime() + COST_DEADLINE_SOON_MS)),
      d.settleUps.countDeclaredBefore(new Date(at.getTime() - SETTLE_UP_OVERDUE_MS)),
      d.emails.countFailedSince(since),
      d.suppressions.countSince(since, ['bounced', 'complained']),
      d.agentToolCalls.statsSince(since),
    ]);
    return {
      at,
      outbox: { count: outbox.count, oldestAt: outbox.oldestAt },
      failedJobs,
      webhooks,
      transfers,
      payoutsAwaitingApproval,
      pledgesPaymentFailed,
      refunding,
      costsUnfundedNearDeadline,
      settleUpsOverdue,
      emails: { failed: failedEmails, bounced },
      toolCalls,
    };
  }

  /**
   * The watch job's step, every five minutes: records the status as gauges, logs each alert that
   * fires and, with `OPS_EMAIL`, queues its email once a day.
   */
  async watch(): Promise<FiringAlert[]> {
    const { jobs, logger, opsEmail } = this.#deps;
    const status = await this.status();
    this.#record(status);
    const firing = firingAlerts(status);
    const day = status.at.toISOString().slice(0, 10);
    for (const alert of firing) {
      logger.warn({ alert: alert.id, detail: alert.detail, runbook: alert.runbook }, 'alert');
      if (opsEmail === null) continue;
      // Its key lets one alert email a day through: pg-boss keeps a finished job's key for 7 days.
      await jobs.enqueue(
        OPS_ALERT_QUEUE,
        { alert: alert.id, detail: alert.detail },
        { key: `${alert.id}:${day}` },
      );
    }
    return firing;
  }

  /** The alert job's step: emails the alert to `OPS_EMAIL`. */
  async sendAlert(id: AlertId, detail: string): Promise<void> {
    const { unitOfWork, email, clock, logger, opsEmail } = this.#deps;
    const alert = ALERTS.find((candidate) => candidate.id === id);
    if (opsEmail === null || alert === undefined) {
      logger.warn({ alert: id }, 'alert not emailed: no OPS_EMAIL, or no such alert');
      return;
    }
    await unitOfWork.run(() =>
      email.queue({
        to: opsEmail,
        template: opsAlertEmail,
        data: {
          title: alert.title,
          detail,
          runbook: alert.runbook,
          at: clock.now().toISOString(),
        },
      }),
    );
  }

  /**
   * The daily money check: sums the day's reconciliations of the ledger with Stripe's payments,
   * reads each transfer sent that day back from Stripe, and adds what waits now. The report is
   * logged and, with `OPS_EMAIL`, emailed. Calls Stripe, so it runs outside a unit.
   */
  async moneyCheck(): Promise<MoneyCheck> {
    const { unitOfWork, reconciliations, transfers, email, clock, logger, opsEmail } = this.#deps;
    const until = clock.now();
    const since = new Date(until.getTime() - STATUS_WINDOW_MS);
    const [day, stuck] = await Promise.all([
      reconciliations.since(since, MAX_RECONCILIATIONS),
      transfers.stuck(),
    ]);
    const ledger = sumReconciliations(day);
    const checked = await this.#checkTransfers(since);
    const toLookAt = ledger.mismatches + (checked?.problems.length ?? 0) + stuck.failed;
    const check: MoneyCheck = {
      since,
      until,
      ledger,
      transfers: checked,
      held: stuck.held,
      failedTransfers: stuck.failed,
      toLookAt,
    };
    logger.info(
      {
        ...ledger,
        transfersChecked: checked?.checked ?? null,
        transferProblems: checked?.problems.length ?? null,
        held: stuck.held.count,
        failedTransfers: stuck.failed,
      },
      'money check',
    );
    if (opsEmail !== null) {
      await unitOfWork.run(() =>
        email.queue({ to: opsEmail, template: moneyCheckEmail, data: check }),
      );
    }
    return check;
  }

  /**
   * Runs a job that failed for good once more (`pnpm ops:retry-job`). False when no failed job has
   * the id.
   */
  retryJob(id: string): Promise<boolean> {
    return this.#deps.jobs.retry(id);
  }

  /**
   * Sends an event again to the consumers that haven't processed it (`pnpm ops:replay-event`).
   *
   * @throws NotFound `event_not_found`, InvalidState `event_not_relayed` from the relay
   */
  replayEvent(id: string): Promise<EventReplay> {
    return this.#deps.relay.replay(id);
  }

  async #checkTransfers(since: Date): Promise<MoneyCheck['transfers']> {
    const { payments, transfers, logger } = this.#deps;
    if (payments === null) return null;
    const sent = await transfers.sentSince(since, MAX_CHECKED_TRANSFERS + 1);
    const complete = sent.length <= MAX_CHECKED_TRANSFERS;
    const problems: TransferProblem[] = [];
    let checked = 0;
    for (const transfer of sent.slice(0, MAX_CHECKED_TRANSFERS)) {
      if (transfer.stripeTransferId === null) continue;
      const problem = compareTransfer(
        transfer,
        transfer.stripeTransferId,
        await payments.retrieveTransfer(transfer.stripeTransferId),
      );
      checked += 1;
      if (problem !== null) problems.push(problem);
    }
    if (!complete) {
      logger.warn({ limit: MAX_CHECKED_TRANSFERS }, 'money check read only the first transfers');
    }
    return { checked, complete, problems };
  }

  /** The status as gauges, for dashboards and the OTLP backend's own alerts. */
  #record(status: SystemStatus): void {
    const { telemetry } = this.#deps;
    const seconds = (backlog: Backlog) => waitedMs(backlog, status.at) / 1_000;
    telemetry.gauge('troupe.outbox.pending', status.outbox.count);
    telemetry.gauge('troupe.outbox.lag', seconds(status.outbox));
    const failing = new Set(status.failedJobs.byQueue.map(({ queue }) => queue));
    for (const queue of this.#failingQueues) {
      if (!failing.has(queue)) telemetry.gauge('troupe.jobs.failed', 0, { queue });
    }
    for (const { queue, failed } of status.failedJobs.byQueue) {
      telemetry.gauge('troupe.jobs.failed', failed, { queue });
    }
    this.#failingQueues.clear();
    for (const queue of failing) this.#failingQueues.add(queue);
    telemetry.gauge('troupe.webhooks.pending', status.webhooks.pending.count);
    telemetry.gauge('troupe.webhooks.lag', seconds(status.webhooks.pending));
    telemetry.gauge('troupe.webhooks.failed', status.webhooks.failed);
    telemetry.gauge('troupe.transfers.held', status.transfers.held.count);
    telemetry.gauge('troupe.transfers.held.age', seconds(status.transfers.held));
    telemetry.gauge('troupe.transfers.failed', status.transfers.failed);
    telemetry.gauge('troupe.payouts.awaiting_approval', status.payoutsAwaitingApproval.count);
    telemetry.gauge(
      'troupe.payouts.awaiting_approval.age',
      seconds(status.payoutsAwaitingApproval),
    );
    telemetry.gauge('troupe.pledges.payment_failed', status.pledgesPaymentFailed);
    telemetry.gauge('troupe.refunds.waiting', status.refunding.count);
    telemetry.gauge('troupe.costs.unfunded_near_deadline', status.costsUnfundedNearDeadline);
    telemetry.gauge('troupe.settle_ups.overdue', status.settleUpsOverdue);
    telemetry.gauge('troupe.emails.failed', status.emails.failed);
    telemetry.gauge('troupe.emails.suppressed', status.emails.bounced);
  }
}

function sumReconciliations(day: readonly Reconciliation[]): MoneyCheck['ledger'] {
  const projects = new Set(day.map((reconciliation) => reconciliation.projectId));
  return {
    projects: projects.size,
    checked: day.reduce((total, { checked }) => total + checked, 0),
    recorded: day.reduce((total, { recorded }) => total + recorded, 0),
    mismatches: day.reduce((total, { mismatches }) => total + mismatches.length, 0),
  };
}

/** How a sent transfer differs from Stripe's record of it, or null when they agree. */
export function compareTransfer(
  transfer: Pick<Transfer, 'id' | 'amountCents' | 'currency' | 'reversedCents'>,
  stripeTransferId: string,
  record: {
    readonly amountCents: number;
    readonly currency: string;
    readonly amountReversedCents: number;
  } | null,
): TransferProblem | null {
  const base = { transferId: transfer.id, stripeTransferId };
  if (record === null) {
    return { ...base, problem: 'missing', detail: `Stripe has no transfer ${stripeTransferId}.` };
  }
  if (record.amountCents !== transfer.amountCents || record.currency !== transfer.currency) {
    return {
      ...base,
      problem: 'amount_differs',
      detail:
        `Troupe sent ${transfer.amountCents} ${transfer.currency}; Stripe has ` +
        `${record.amountCents} ${record.currency}.`,
    };
  }
  if (record.amountReversedCents !== transfer.reversedCents) {
    return {
      ...base,
      problem: 'reversals_differ',
      detail:
        `Troupe has ${transfer.reversedCents} reversed; Stripe has ` +
        `${record.amountReversedCents}.`,
    };
  }
  return null;
}
