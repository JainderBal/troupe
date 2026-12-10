import { HELD_REMINDER_MS } from './payouts.js';

/**
 * What an operator watches (#59): work that is stuck or failing, and money that waits. `pnpm
 * ops:status` prints it; the watch job turns it into gauges every five minutes, and emails each
 * alert that fires to `OPS_EMAIL`, once a day, with the runbook that says what to do.
 */

/** Things waiting: how many, and when the oldest of them started waiting. */
export interface Backlog {
  readonly count: number;
  readonly oldestAt: Date | null;
}

export const NO_BACKLOG: Backlog = { count: 0, oldestAt: null };

/** The backlog of things that started waiting at `since`. */
export function backlogOf(since: readonly Date[]): Backlog {
  let oldestAt: Date | null = null;
  for (const at of since) if (oldestAt === null || at < oldestAt) oldestAt = at;
  return { count: since.length, oldestAt };
}

/** By tool, the most calls first, then by name. */
export function byCalls(a: ToolCallStats, b: ToolCallStats): number {
  return b.calls - a.calls || (a.tool < b.tool ? -1 : a.tool > b.tool ? 1 : 0);
}

/** A job that failed for good: its attempts ran out, or it gave up. */
export interface FailedJob {
  readonly id: string;
  readonly queue: string;
  readonly failedAt: Date;
  /** Its last attempt's error, as the queue kept it. */
  readonly error: string | null;
}

/** The jobs that failed for good over a window. */
export interface FailedJobs {
  readonly total: number;
  /** By queue, the most failures first. */
  readonly byQueue: readonly { readonly queue: string; readonly failed: number }[];
  /** The latest of them, the latest first. */
  readonly latest: readonly FailedJob[];
}

/** One tool's calls through MCP over a window, and how many of them failed or were refused. */
export interface ToolCallStats {
  readonly tool: string;
  readonly calls: number;
  readonly errors: number;
}

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** Failed jobs, failed emails, bounces and tool calls count over the last day. */
export const STATUS_WINDOW_MS = DAY_MS;
/** The most transfers the daily money check reads back from Stripe. */
export const MAX_CHECKED_TRANSFERS_A_DAY = 200;
/** How many failed jobs a status lists. */
export const MAX_LISTED_FAILED_JOBS = 20;
/** The relay hands events out within seconds; one waiting this long means it stopped. */
export const OUTBOX_LAG_LIMIT_MS = 5 * MINUTE_MS;
/** Stripe's events are handled within seconds, retries included; this long means they're stuck. */
export const WEBHOOK_LAG_LIMIT_MS = 15 * MINUTE_MS;
/** A cost's refunds go out within minutes; after an hour, something stopped them. */
export const REFUND_LIMIT_MS = 60 * MINUTE_MS;
/** A cost still being paid for is near its deadline in the last two days before it. */
export const COST_DEADLINE_SOON_MS = 2 * DAY_MS;
/** A settle-up declared a week ago and still not paid in is overdue. */
export const SETTLE_UP_OVERDUE_MS = 7 * DAY_MS;

export interface SystemStatus {
  readonly at: Date;
  /** Events not yet handed to their consumers. */
  readonly outbox: Backlog;
  /** Jobs that failed for good in the last day. */
  readonly failedJobs: FailedJobs;
  /** Stripe's events not yet handled, and those whose handlers gave up. */
  readonly webhooks: { readonly pending: Backlog; readonly failed: number };
  /** Transfers held until their member has a payout account, and those that failed. */
  readonly transfers: { readonly held: Backlog; readonly failed: number };
  /** Payouts proposed and waiting for every member's approval. */
  readonly payoutsAwaitingApproval: Backlog;
  /** Pledges whose charge failed: their backers have 7 days to pay. */
  readonly pledgesPaymentFailed: number;
  /** Costs giving back what their members paid. */
  readonly refunding: Backlog;
  /** Costs still being paid for whose deadline is less than two days away. */
  readonly costsUnfundedNearDeadline: number;
  /** Settle-ups declared over a week ago and still not paid in. */
  readonly settleUpsOverdue: number;
  /** Emails that failed in the last day, and addresses suppressed since for bounces or complaints. */
  readonly emails: { readonly failed: number; readonly bounced: number };
  /** Tool calls through MCP in the last day, by tool, the most first. */
  readonly toolCalls: readonly ToolCallStats[];
}

/** A transfer whose record at Stripe differs from Troupe's. */
export interface TransferProblem {
  readonly transferId: string;
  readonly stripeTransferId: string;
  readonly problem: 'missing' | 'amount_differs' | 'reversals_differ';
  /** What differs, in a sentence. */
  readonly detail: string;
}

/** The daily money check (#59): the day's books against Stripe, and what waits. */
export interface MoneyCheck {
  /** The 24 hours checked, up to when the check ran. */
  readonly since: Date;
  readonly until: Date;
  /** The ledger against Stripe's payments: the day's reconciliations (#39), summed. */
  readonly ledger: {
    readonly projects: number;
    readonly checked: number;
    readonly recorded: number;
    readonly mismatches: number;
  };
  /** The transfers sent in the day, each read back from Stripe; null without Stripe. */
  readonly transfers: {
    readonly checked: number;
    /** False when there were more than it reads a day: the rest wait for tomorrow. */
    readonly complete: boolean;
    readonly problems: readonly TransferProblem[];
  } | null;
  /** Transfers held for a payout account, and those that failed, now. */
  readonly held: Backlog;
  readonly failedTransfers: number;
  /** How many things need a look: mismatches, transfer problems and failed transfers. */
  readonly toLookAt: number;
}

export const ALERT_IDS = [
  'outbox_lag',
  'jobs_failed',
  'webhooks_stuck',
  'transfers_stuck',
  'pledge_charges_failed',
  'refunds_stuck',
  'emails_failing',
] as const;
export type AlertId = (typeof ALERT_IDS)[number];

/** Something wrong enough for an operator to look at, and the runbook that says what to do. */
export interface Alert {
  readonly id: AlertId;
  /** What is wrong, as the alert email's subject says it. */
  readonly title: string;
  /** The runbook, as a path from the repository's root. */
  readonly runbook: string;
  /** Why it fires now, in a sentence; null when it doesn't. */
  readonly check: (status: SystemStatus) => string | null;
}

export interface FiringAlert {
  readonly id: AlertId;
  readonly title: string;
  readonly runbook: string;
  readonly detail: string;
}

/** How long the oldest of a backlog has waited at `at`; 0 for an empty one. */
export function waitedMs(backlog: Backlog, at: Date): number {
  return backlog.oldestAt === null ? 0 : Math.max(0, at.getTime() - backlog.oldestAt.getTime());
}

/** A duration as people say it: `45 seconds`, `12 minutes`, `3 hours`, `9 days`. */
export function durationText(ms: number): string {
  const units: readonly [number, string][] = [
    [DAY_MS, 'day'],
    [60 * MINUTE_MS, 'hour'],
    [MINUTE_MS, 'minute'],
    [1_000, 'second'],
  ];
  for (const [size, unit] of units) {
    if (ms >= size) return counted(Math.floor(ms / size), unit);
  }
  return counted(0, 'second');
}

function counted(count: number, noun: string, plural = `${noun}s`): string {
  return `${count.toLocaleString('en-US')} ${count === 1 ? noun : plural}`;
}

export const ALERTS: readonly Alert[] = [
  {
    id: 'outbox_lag',
    title: 'Events are waiting for the relay',
    runbook: 'docs/runbooks/outbox-lag.md',
    check: ({ at, outbox }) => {
      const waited = waitedMs(outbox, at);
      if (waited <= OUTBOX_LAG_LIMIT_MS) return null;
      return `${counted(outbox.count, 'event')} waiting, the oldest for ${durationText(waited)}.`;
    },
  },
  {
    id: 'jobs_failed',
    title: 'Jobs failed',
    runbook: 'docs/runbooks/failed-jobs.md',
    check: ({ failedJobs }) => {
      if (failedJobs.total === 0) return null;
      const queues = failedJobs.byQueue.map(({ queue, failed }) => `${queue} (${failed})`);
      return `${counted(failedJobs.total, 'job')} failed for good in the last day: ${queues.join(', ')}.`;
    },
  },
  {
    id: 'webhooks_stuck',
    title: "Stripe's events are stuck",
    runbook: 'docs/runbooks/webhook-failures.md',
    check: ({ at, webhooks }) => {
      const waited = waitedMs(webhooks.pending, at);
      const parts: string[] = [];
      if (waited > WEBHOOK_LAG_LIMIT_MS) {
        parts.push(
          `${counted(webhooks.pending.count, 'event')} waiting, the oldest for ${durationText(waited)}`,
        );
      }
      if (webhooks.failed > 0) parts.push(`${counted(webhooks.failed, 'event')} failed`);
      return parts.length === 0 ? null : `${parts.join('; ')}.`;
    },
  },
  {
    id: 'transfers_stuck',
    title: 'Transfers are stuck',
    runbook: 'docs/runbooks/stuck-transfers.md',
    check: ({ at, transfers }) => {
      const waited = waitedMs(transfers.held, at);
      const parts: string[] = [];
      if (transfers.failed > 0) parts.push(`${counted(transfers.failed, 'transfer')} failed`);
      if (waited > HELD_REMINDER_MS) {
        parts.push(
          `${counted(transfers.held.count, 'transfer')} held, the oldest for ${durationText(waited)}`,
        );
      }
      return parts.length === 0 ? null : `${parts.join('; ')}.`;
    },
  },
  {
    id: 'pledge_charges_failed',
    title: "Backers' charges failed",
    runbook: 'docs/runbooks/failed-pledge-charges.md',
    check: ({ pledgesPaymentFailed }) =>
      pledgesPaymentFailed === 0
        ? null
        : `${counted(pledgesPaymentFailed, 'pledge')} couldn't be charged; their backers have 7 days to pay.`,
  },
  {
    id: 'refunds_stuck',
    title: 'Refunds are stuck',
    runbook: 'docs/runbooks/failed-refunds.md',
    check: ({ at, refunding }) => {
      const waited = waitedMs(refunding, at);
      if (waited <= REFUND_LIMIT_MS) return null;
      return `${counted(refunding.count, 'cost')} refunding, the oldest for ${durationText(waited)}.`;
    },
  },
  {
    id: 'emails_failing',
    title: 'Emails are failing',
    runbook: 'docs/runbooks/email-bounces.md',
    check: ({ emails }) => {
      const parts: string[] = [];
      if (emails.failed > 0) parts.push(`${counted(emails.failed, 'email')} failed`);
      if (emails.bounced > 0) {
        parts.push(`${counted(emails.bounced, 'address', 'addresses')} bounced or complained`);
      }
      return parts.length === 0 ? null : `${parts.join('; ')} in the last day.`;
    },
  },
];

/** The alerts that fire for `status`, in `ALERTS`' order. */
export function firingAlerts(status: SystemStatus): FiringAlert[] {
  const firing: FiringAlert[] = [];
  for (const { id, title, runbook, check } of ALERTS) {
    const detail = check(status);
    if (detail !== null) firing.push({ id, title, runbook, detail });
  }
  return firing;
}

function waiting(backlog: Backlog, at: Date, noun: string): string {
  if (backlog.count === 0) return 'none';
  return `${counted(backlog.count, noun)}, the oldest for ${durationText(waitedMs(backlog, at))}`;
}

/** The status as `pnpm ops:status` prints it: a line a topic, then the alerts that fire. */
export function statusReport(status: SystemStatus): string {
  const { at, failedJobs, webhooks, transfers, emails, toolCalls } = status;
  const lines = [
    `Troupe at ${at.toISOString()}`,
    '',
    `Outbox: ${waiting(status.outbox, at, 'event')}.`,
    `Failed jobs, last day: ${failedJobs.total}.`,
    ...failedJobs.latest.map(
      (job) =>
        `  ${job.id}  ${job.queue}  ${job.failedAt.toISOString()}  ${job.error ?? 'no error kept'}`,
    ),
    `Stripe's events waiting: ${waiting(webhooks.pending, at, 'event')}. Failed: ${webhooks.failed}.`,
    `Transfers held: ${waiting(transfers.held, at, 'transfer')}. Failed: ${transfers.failed}.`,
    `Payouts awaiting approval: ${waiting(status.payoutsAwaitingApproval, at, 'payout')}.`,
    `Pledges whose charge failed: ${status.pledgesPaymentFailed}.`,
    `Costs refunding: ${waiting(status.refunding, at, 'cost')}.`,
    `Costs near their deadline, not yet paid for: ${status.costsUnfundedNearDeadline}.`,
    `Settle-ups overdue: ${status.settleUpsOverdue}.`,
    `Emails, last day: ${emails.failed} failed; ${counted(emails.bounced, 'address', 'addresses')} ` +
      'bounced or complained.',
    `Agent tool calls, last day: ${toolCalls.reduce((total, { calls }) => total + calls, 0)}.`,
    ...toolCalls.map(({ tool, calls, errors }) => `  ${tool}: ${calls}, ${errors} failed`),
    '',
  ];
  const firing = firingAlerts(status);
  if (firing.length === 0) {
    lines.push('Alerts: none.');
  } else {
    lines.push('Alerts:');
    for (const alert of firing) {
      lines.push(`  ${alert.title}: ${alert.detail}`, `    What to do: ${alert.runbook}`);
    }
  }
  return `${lines.join('\n')}\n`;
}
