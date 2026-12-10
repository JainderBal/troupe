import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ALERT_IDS,
  ALERTS,
  backlogOf,
  durationText,
  firingAlerts,
  NO_BACKLOG,
  statusReport,
  type SystemStatus,
  waitedMs,
} from './system-status.js';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const at = new Date('2026-12-10T12:00:00.000Z');
const ago = (ms: number) => new Date(at.getTime() - ms);
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** All quiet: nothing waits, nothing failed. */
function quiet(changes: Partial<SystemStatus> = {}): SystemStatus {
  return {
    at,
    outbox: NO_BACKLOG,
    failedJobs: { total: 0, byQueue: [], latest: [] },
    webhooks: { pending: NO_BACKLOG, failed: 0 },
    transfers: { held: NO_BACKLOG, failed: 0 },
    payoutsAwaitingApproval: NO_BACKLOG,
    pledgesPaymentFailed: 0,
    refunding: NO_BACKLOG,
    costsUnfundedNearDeadline: 0,
    settleUpsOverdue: 0,
    emails: { failed: 0, bounced: 0 },
    toolCalls: [],
    ...changes,
  };
}

const ids = (status: SystemStatus) => firingAlerts(status).map((alert) => alert.id);

describe('system status', () => {
  it('says how long things waited, as people say it', () => {
    expect(durationText(0)).toBe('0 seconds');
    expect(durationText(1_000)).toBe('1 second');
    expect(durationText(45_000)).toBe('45 seconds');
    expect(durationText(12 * MINUTE + 59_000)).toBe('12 minutes');
    expect(durationText(3 * 60 * MINUTE)).toBe('3 hours');
    expect(durationText(9 * DAY + 5 * MINUTE)).toBe('9 days');
    expect(durationText(1_000 * DAY)).toBe('1,000 days');
  });

  it('counts a backlog from when each thing started waiting', () => {
    expect(backlogOf([])).toEqual(NO_BACKLOG);
    expect(backlogOf([ago(MINUTE), ago(DAY), ago(0)])).toEqual({ count: 3, oldestAt: ago(DAY) });
    expect(waitedMs(backlogOf([ago(DAY)]), at)).toBe(DAY);
    expect(waitedMs(NO_BACKLOG, at)).toBe(0);
  });

  it('fires nothing while all is quiet, or while things wait less than their limits', () => {
    expect(firingAlerts(quiet())).toEqual([]);
    expect(
      ids(
        quiet({
          outbox: { count: 40, oldestAt: ago(5 * MINUTE) },
          webhooks: { pending: { count: 3, oldestAt: ago(15 * MINUTE) }, failed: 0 },
          transfers: { held: { count: 2, oldestAt: ago(14 * DAY) }, failed: 0 },
          refunding: { count: 1, oldestAt: ago(60 * MINUTE) },
          payoutsAwaitingApproval: { count: 4, oldestAt: ago(30 * DAY) },
          costsUnfundedNearDeadline: 2,
          settleUpsOverdue: 5,
        }),
      ),
    ).toEqual([]);
  });

  it('fires each alert past its limit, with why', () => {
    const status = quiet({
      outbox: { count: 40, oldestAt: ago(6 * MINUTE) },
      failedJobs: {
        total: 3,
        byQueue: [
          { queue: 'email.send', failed: 2 },
          { queue: 'payout.send', failed: 1 },
        ],
        latest: [],
      },
      webhooks: { pending: { count: 3, oldestAt: ago(2 * 60 * MINUTE) }, failed: 1 },
      transfers: { held: { count: 2, oldestAt: ago(15 * DAY) }, failed: 1 },
      pledgesPaymentFailed: 4,
      refunding: { count: 1, oldestAt: ago(61 * MINUTE) },
      emails: { failed: 2, bounced: 1 },
    });

    expect(firingAlerts(status)).toEqual([
      expect.objectContaining({
        id: 'outbox_lag',
        detail: '40 events waiting, the oldest for 6 minutes.',
      }),
      expect.objectContaining({
        id: 'jobs_failed',
        detail: '3 jobs failed for good in the last day: email.send (2), payout.send (1).',
      }),
      expect.objectContaining({
        id: 'webhooks_stuck',
        detail: '3 events waiting, the oldest for 2 hours; 1 event failed.',
      }),
      expect.objectContaining({
        id: 'transfers_stuck',
        detail: '1 transfer failed; 2 transfers held, the oldest for 15 days.',
      }),
      expect.objectContaining({
        id: 'pledge_charges_failed',
        detail: "4 pledges couldn't be charged; their backers have 7 days to pay.",
      }),
      expect.objectContaining({
        id: 'refunds_stuck',
        detail: '1 cost refunding, the oldest for 1 hour.',
      }),
      expect.objectContaining({
        id: 'emails_failing',
        detail: '2 emails failed; 1 address bounced or complained in the last day.',
      }),
    ]);
    expect(ids(quiet({ webhooks: { pending: NO_BACKLOG, failed: 2 } }))).toEqual([
      'webhooks_stuck',
    ]);
    expect(ids(quiet({ transfers: { held: NO_BACKLOG, failed: 1 } }))).toEqual(['transfers_stuck']);
    expect(ids(quiet({ emails: { failed: 0, bounced: 3 } }))).toEqual(['emails_failing']);
  });

  it('gives every alert an id of its own and a runbook that exists', () => {
    expect(ALERTS.map((alert) => alert.id)).toEqual([...ALERT_IDS]);
    for (const alert of ALERTS) {
      expect(alert.runbook).toMatch(/^docs\/runbooks\/[a-z-]+\.md$/);
      expect(existsSync(path.join(repositoryRoot, alert.runbook)), alert.runbook).toBe(true);
    }
  });

  it('prints a status line by line, then the alerts and what to do', () => {
    const report = statusReport(
      quiet({
        failedJobs: {
          total: 1,
          byQueue: [{ queue: 'email.send', failed: 1 }],
          latest: [
            {
              id: '0190f1c2-0000-7000-8000-000000000001',
              queue: 'email.send',
              failedAt: ago(MINUTE),
              error: 'Resend refused it',
            },
          ],
        },
        webhooks: { pending: { count: 1, oldestAt: ago(2 * 60 * MINUTE) }, failed: 0 },
        transfers: { held: { count: 1, oldestAt: ago(3 * DAY) }, failed: 0 },
        toolCalls: [{ tool: 'list_tasks', calls: 12, errors: 1 }],
      }),
    );

    expect(report).toContain('Troupe at 2026-12-10T12:00:00.000Z\n');
    expect(report).toContain('Outbox: none.\n');
    expect(report).toContain(
      'Failed jobs, last day: 1.\n' +
        '  0190f1c2-0000-7000-8000-000000000001  email.send  2026-12-10T11:59:00.000Z  ' +
        'Resend refused it\n',
    );
    expect(report).toContain(
      "Stripe's events waiting: 1 event, the oldest for 2 hours. Failed: 0.\n",
    );
    expect(report).toContain('Transfers held: 1 transfer, the oldest for 3 days. Failed: 0.\n');
    expect(report).toContain('Agent tool calls, last day: 12.\n  list_tasks: 12, 1 failed\n');
    expect(report).toContain('\nAlerts:\n  Jobs failed: 1 job failed for good in the last day');
    expect(report).toContain(
      "  Stripe's events are stuck: 1 event waiting, the oldest for 2 hours.\n" +
        '    What to do: docs/runbooks/webhook-failures.md\n',
    );
    expect(statusReport(quiet())).toMatch(/\nAlerts: none\.\n$/);
  });
});
