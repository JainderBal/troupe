import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Campaign, Pledge, PledgeStatus } from '../src/domain/campaigns.js';
import { closedCampaign } from '../src/domain/collection.js';
import { PostgresCampaignRepository } from '../src/infra/db/campaign-repository.js';
import {
  PostgresEmailRepository,
  PostgresEmailSuppressionRepository,
} from '../src/infra/db/email-repository.js';
import { PostgresIncomeRepository } from '../src/infra/db/ledger-repository.js';
import { PostgresOutboxRepository } from '../src/infra/db/outbox-repository.js';
import { PostgresPledgeRepository } from '../src/infra/db/pledge-repository.js';
import { PostgresProjectRepository } from '../src/infra/db/project-repository.js';
import { PostgresUnitOfWork } from '../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../src/infra/db/user-repository.js';
import { UuidV7Generator } from '../src/infra/uuid-v7.js';
import type { EnqueueOptions, JobPayload, JobQueue } from '../src/ports/jobs.js';
import { CollectionService } from '../src/services/collection.js';
import { EmailService } from '../src/services/email/email-service.js';
import { EventRecorder } from '../src/services/events.js';
import { RecordingEmailSender } from '../src/testing/email.js';
import { FixedClock } from '../src/testing/fixed-clock.js';
import { silentLogger } from '../src/testing/memory-logger.js';
import { FakePayments } from '../src/testing/payments.js';
import { useTestDatabase } from '../src/testing/postgres.js';

const testDatabase = useTestDatabase();

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

/**
 * Pledges in Postgres, where the first change of a pledge to `hold` keeps its unit of work open,
 * with the locks it took, until `release` opens.
 */
class HeldPledges extends PostgresPledgeRepository {
  readonly updated = gate();
  readonly release = gate();
  hold: PledgeStatus = 'paid';
  #held = false;

  override async update(pledge: Pledge): Promise<void> {
    await super.update(pledge);
    if (pledge.status === this.hold && !this.#held) {
      this.#held = true;
      this.updated.open();
      await this.release.opened;
    }
  }
}

/** Jobs kept, not run: what the charge enqueues is not what these tests are about. */
class KeptJobs implements JobQueue {
  readonly keys = new Set<string>();

  enqueue(_name: string, _payload: JobPayload, options?: EnqueueOptions): Promise<string | null> {
    const key = options?.key ?? randomUUID();
    if (this.keys.has(key)) return Promise.resolve(null);
    this.keys.add(key);
    return Promise.resolve(randomUUID());
  }

  schedule(): Promise<void> {
    return Promise.resolve();
  }

  work(): Promise<void> {
    return Promise.resolve();
  }
}

/**
 * A campaign in Postgres whose deadline passed with its goal pledged, so it collects, and Ann's
 * active pledge of $30.00, which reaches it, waiting to be charged.
 */
async function collecting() {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const unitOfWork = new PostgresUnitOfWork(db, silentLogger);
  const clock = new FixedClock('2026-12-10T10:00:00.000Z');
  const ids = new UuidV7Generator(() => clock.now().getTime());
  const users = new PostgresUserRepository(unitOfWork);
  const projects = new PostgresProjectRepository(unitOfWork);
  const campaigns = new PostgresCampaignRepository(unitOfWork);
  const pledges = new HeldPledges(unitOfWork);
  const jobs = new KeptJobs();
  const stripe = new FakePayments();
  const events = new EventRecorder({
    outbox: new PostgresOutboxRepository(unitOfWork),
    ids,
    clock,
  });
  const email = new EmailService({
    unitOfWork,
    emails: new PostgresEmailRepository(unitOfWork),
    suppressions: new PostgresEmailSuppressionRepository(unitOfWork),
    jobs,
    sender: new RecordingEmailSender(),
    clock,
    ids,
    logger: silentLogger,
    keepContent: true,
  });
  const collection = new CollectionService({
    unitOfWork,
    projects,
    campaigns,
    pledges,
    incomes: new PostgresIncomeRepository(unitOfWork),
    payments: stripe,
    checkouts: { syncCheckout: () => Promise.resolve() },
    email,
    jobs,
    events,
    clock,
    logger: silentLogger,
    webUrl: 'https://app.troupe.test',
  });

  const at = new Date('2026-11-10T10:00:00.000Z');
  const deadline = new Date('2026-12-09T18:00:00.000Z');
  const ada = randomUUID();
  await users.provision({
    id: ada,
    clerkUserId: `user_${ada}`,
    email: null,
    emailVerified: false,
    displayName: 'ada',
    avatarUrl: null,
    timezone: 'UTC',
    clerkUpdatedAt: null,
    createdAt: at,
  });
  const projectId = randomUUID();
  const draft: Campaign = {
    id: randomUUID(),
    projectId,
    status: 'draft',
    goalCents: 2_500,
    deadline,
    sourceKey: null,
    currency: null,
    launchedAt: null,
    launchedBy: null,
    collectUntil: null,
    endedAt: null,
    endedBy: null,
    settledAt: null,
    rewards: [],
    version: 1,
    createdBy: ada,
    createdAt: at,
    updatedAt: at,
  };
  const live: Campaign = {
    ...draft,
    status: 'live',
    sourceKey: 'backing',
    currency: 'usd',
    launchedAt: at,
    launchedBy: ada,
    version: 2,
  };
  const backer = `ann-${randomUUID()}@example.com`;
  const pending: Pledge = {
    id: randomUUID(),
    campaignId: draft.id,
    rewardId: null,
    amountCents: 3_000,
    email: backer,
    refCode: null,
    status: 'pending',
    stripeCustomerId: 'cus_test1',
    checkoutSessionId: `cs_test_${randomUUID().replaceAll('-', '')}`,
    checkoutExpiresAt: new Date(at.getTime() + 31 * 60_000),
    setupIntentId: null,
    paymentMethodId: null,
    linkTokenHash: null,
    createdAt: at,
    updatedAt: at,
    activatedAt: null,
    cancelledAt: null,
    paymentIntentId: null,
    paidAt: null,
    chargeFailure: null,
    payCheckoutSessionId: null,
    payCheckoutExpiresAt: null,
    payAttempts: 0,
    refundId: null,
    refundedCents: null,
    endedAt: null,
  };
  const active: Pledge = {
    ...pending,
    status: 'active',
    setupIntentId: 'seti_test1',
    paymentMethodId: 'pm_test1',
    linkTokenHash: 'a'.repeat(64),
    activatedAt: at,
  };
  await unitOfWork.run(async () => {
    await projects.insert({
      id: projectId,
      title: 'Night Market',
      description: null,
      pitchVideoUrl: null,
      plan: null,
      pageStatus: 'open',
      pageToken: 'b'.repeat(43),
      pageOpenedAt: at,
      pageClosedAt: null,
      timezone: 'UTC',
      status: 'active',
      activatedAt: at,
      completedAt: null,
      cancelledAt: null,
      createdBy: ada,
      createdAt: at,
      updatedAt: at,
      version: 1,
    });
    await campaigns.insert(draft);
    await campaigns.update(live);
    await campaigns.update(closedCampaign(live, active.amountCents, clock.now()));
    await pledges.insert(pending);
    await pledges.update(active);
  });
  // Stripe keeps Ann's card on her customer.
  stripe.cards.set('pm_test1', { customerId: 'cus_test1' });

  /**
   * Starts `first`, lets it change the pledge to `pledges.hold` and keep its unit open, starts
   * `second`, which waits on that unit's lock, then lets the first finish.
   */
  async function race(first: () => Promise<unknown>, second: () => Promise<unknown>) {
    const firstDone = first();
    await pledges.updated.opened;
    const secondDone = second();
    await expect
      .poll(async () => {
        const waiting = await db.execute<{ count: number }>(
          sql`select count(*)::int as count from pg_stat_activity
              where datname = current_database() and wait_event_type = 'Lock'`,
        );
        return waiting.rows[0]?.count;
      })
      .toBe(1);
    pledges.release.open();
    return Promise.allSettled([firstDone, secondDone]);
  }

  /** The project's events recorded, in order. */
  async function recorded(): Promise<string[]> {
    const rows = await db.execute<{ type: string }>(
      sql`select type from outbox_events where project_id = ${projectId} order by position`,
    );
    return rows.rows.map(({ type }) => type);
  }

  /** The templates of the emails queued to Ann. */
  async function mailed(): Promise<string[]> {
    const rows = await db.execute<{ template: string }>(
      sql`select template from emails where to_address = ${backer} order by created_at`,
    );
    return rows.rows.map(({ template }) => template);
  }

  return { collection, campaigns, pledges, jobs, stripe, active, race, recorded, mailed };
}

describe('charging pledges in Postgres (#98)', () => {
  it.each([
    ['keeps its payment', 'charging'],
    ['writes how the charge ended', 'paid'],
  ] as const)(
    'charges a pledge once when its job runs twice, the second waiting while the first %s',
    async (_while, hold) => {
      const { collection, campaigns, pledges, jobs, stripe, active, race, recorded, mailed } =
        await collecting();
      pledges.hold = hold;

      const outcomes = await race(
        () => collection.charge(active.id),
        () => collection.charge(active.id),
      );

      expect(outcomes).toEqual([
        { status: 'fulfilled', value: undefined },
        { status: 'fulfilled', value: undefined },
      ]);
      // One payment, confirmed once: the second confirm was Stripe's answer to the first, again.
      expect([...stripe.offSessionPayments.values()]).toEqual([
        expect.objectContaining({ paymentMethodId: 'pm_test1', status: 'succeeded' }),
      ]);
      const [payment] = stripe.offSessionPayments.keys();
      expect(await pledges.get(active.id)).toMatchObject({
        status: 'paid',
        paymentIntentId: payment,
      });
      expect(await campaigns.get(active.campaignId)).toMatchObject({ status: 'funded' });
      expect(await recorded()).toEqual(['pledge.paid', 'campaign.funded']);
      expect(await mailed()).toEqual(['pledge-paid']);
      expect([...jobs.keys].filter((key) => key.startsWith('pledge-card:'))).toEqual([
        `pledge-card:${active.id}`,
      ]);
    },
  );
});
