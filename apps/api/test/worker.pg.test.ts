import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../src/testing/postgres.js';
import { logged, logLines, startWorker } from './support/main-process.js';

const testDatabase = useTestDatabase();

describe('worker with Postgres', () => {
  it('migrates, schedules its jobs, and stops cleanly on SIGTERM', async () => {
    const run = startWorker({
      NODE_ENV: 'test',
      LOG_LEVEL: 'info',
      DATABASE_URL: testDatabase.url,
    });
    try {
      const started = await logged(run, 'worker started');
      expect(started.jobs).toEqual([
        'maintenance.purge-expired',
        'email.send',
        'invitations.expire',
        'assets.clean-up',
        'brief.sweep',
        'brief.write',
        'release.remind',
        'stripe.event',
        'ledger.fee',
        'ledger.reconcile',
        'pledge.release-card',
        'campaign.sweep',
        'pledge.charge',
        'pledge.refund',
        'project.ship-by-sweep',
        'cost.fund',
        'contribution.settle',
        'contribution.expire-checkout',
        'contribution.sweep',
        'cost.release',
        'contribution.refund',
        'cost.sweep',
        'payout.send',
        'payout.reverse',
        'payout.sweep',
        'offer.sync',
        'sales.refund',
        'settle-up.remind',
        'data-exports.build',
        'identity.delete-user',
        'ops.watch',
        'ops.alert',
        'ops.money-check',
        'events.memberships',
        'events.activity',
        'events.notifications',
        'events.agent-tokens',
        'events.credits',
        'events.security-events',
        'events.payout-accounts',
        'events.cost-releases',
        'events.payouts',
        'events.applications',
        'events.data-exports',
      ]);
      const messages = () => logLines(run.output().stdout).map((entry) => entry.msg);
      expect(messages().some((message) => /migrations/.test(String(message)))).toBe(true);

      const schedules = await testDatabase.database.db.execute<{
        name: string;
        cron: string;
        timezone: string;
      }>(`select name, cron, timezone from pgboss.schedule order by name`);
      expect(schedules.rows).toEqual([
        { name: 'assets.clean-up', cron: '*/15 * * * *', timezone: 'UTC' },
        // Finds each project's morning in its own time zone.
        { name: 'brief.sweep', cron: '*/15 * * * *', timezone: 'UTC' },
        // Closes campaigns at their deadline, and settles them a week later.
        { name: 'campaign.sweep', cron: '*/5 * * * *', timezone: 'UTC' },
        // Asks for the shares of costs approved without asking, and reminds whoever hasn't paid
        // theirs once a project day.
        { name: 'contribution.sweep', cron: '41 * * * *', timezone: 'UTC' },
        // Starts again releases and refunds that gave up, cancels costs past their deadline, and
        // tells members of an overdue receipt.
        { name: 'cost.sweep', cron: '53 * * * *', timezone: 'UTC' },
        { name: 'invitations.expire', cron: '*/15 * * * *', timezone: 'UTC' },
        // Compares the ledger with Stripe once a day, at a quiet minute.
        { name: 'ledger.reconcile', cron: '23 4 * * *', timezone: 'UTC' },
        { name: 'maintenance.purge-expired', cron: '*/10 * * * *', timezone: 'UTC' },
        // Emails the day's money check, after the ledger's reconciliation.
        { name: 'ops.money-check', cron: '7 5 * * *', timezone: 'UTC' },
        // Reads where things stand as gauges, and emails each alert that fires once a day.
        { name: 'ops.watch', cron: '*/5 * * * *', timezone: 'UTC' },
        // Starts again payouts' transfers and reversals that gave up, and reminds members whose
        // transfer has waited two weeks for their payout account.
        { name: 'payout.sweep', cron: '47 * * * *', timezone: 'UTC' },
        // Warns funded projects 30 and 7 days before they must ship, and cancels those that
        // didn't, each by its own day.
        { name: 'project.ship-by-sweep', cron: '17 * * * *', timezone: 'UTC' },
        // Finds each project's release day in its own time zone.
        { name: 'release.remind', cron: '*/15 * * * *', timezone: 'UTC' },
        // Reminds each settled-up source's receiver of last month, from 9:00 on the first in the
        // project's time zone.
        { name: 'settle-up.remind', cron: '7 * * * *', timezone: 'UTC' },
      ]);

      run.child.kill('SIGTERM');
      const [code] = await run.closed;
      expect(code).toBe(0);
      expect(messages()).toEqual(expect.arrayContaining(['shutdown requested', 'worker stopped']));
      expect(run.output().stdout).not.toContain(testDatabase.url);
    } finally {
      run.child.kill('SIGKILL');
    }
  }, 60_000);

  it('exits 1 when it cannot reach the database', async () => {
    const unreachable = new URL(testDatabase.url);
    unreachable.port = '1';
    const run = startWorker({
      NODE_ENV: 'test',
      LOG_LEVEL: 'info',
      DATABASE_URL: unreachable.toString(),
    });
    const [code] = await run.closed;
    expect(code).toBe(1);
    const messages = logLines(run.output().stdout).map((entry) => entry.msg);
    expect(messages).toContain('worker failed to start');
    expect(messages).not.toContain('worker started');
  }, 30_000);
});
