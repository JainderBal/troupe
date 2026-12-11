import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { CancelRequest } from '../src/domain/cancel-requests.js';
import type { Actor } from '../src/domain/users.js';
import { PostgresAgreementRepository } from '../src/infra/db/agreement-repository.js';
import { PostgresContributionRepository } from '../src/infra/db/contribution-repository.js';
import { PostgresCostChangeRepository } from '../src/infra/db/cost-change-repository.js';
import { PostgresCostRepository } from '../src/infra/db/cost-repository.js';
import { PostgresCampaignRepository } from '../src/infra/db/campaign-repository.js';
import {
  PostgresCancelRequestRepository,
  PostgresShipByWarningRepository,
} from '../src/infra/db/cancel-request-repository.js';
import { PostgresLedgerRepository } from '../src/infra/db/ledger-repository.js';
import { PostgresOutboxRepository } from '../src/infra/db/outbox-repository.js';
import {
  PostgresMembershipRepository,
  PostgresProjectRepository,
} from '../src/infra/db/project-repository.js';
import { PostgresTermsRepository } from '../src/infra/db/terms-repository.js';
import { PostgresUnitOfWork } from '../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../src/infra/db/user-repository.js';
import { MemoryJobQueue } from '../src/infra/memory-job-queue.js';
import { refundSalesJob } from '../src/jobs/offers.js';
import { UuidV7Generator } from '../src/infra/uuid-v7.js';
import { Authz } from '../src/services/authz.js';
import { CancelRequestLapser } from '../src/services/cancel-request-lapser.js';
import { CancelRequestService } from '../src/services/cancel-requests.js';
import { ContributionCanceller } from '../src/services/contributions.js';
import { CostHistory } from '../src/services/cost-history.js';
import { CostLapser } from '../src/services/cost-lapser.js';
import { EventRecorder } from '../src/services/events.js';
import { ProposalCanceller } from '../src/services/terms.js';
import { FixedClock } from '../src/testing/fixed-clock.js';
import { silentLogger } from '../src/testing/memory-logger.js';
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
 * Cancel requests in Postgres, where the first approval saved holds its unit of work open, with
 * the project's lock, until `release` opens.
 */
class HeldCancelRequests extends PostgresCancelRequestRepository {
  readonly updated = gate();
  readonly release = gate();
  #updates = 0;

  override async update(request: CancelRequest): Promise<void> {
    await super.update(request);
    this.#updates += 1;
    if (this.#updates === 1) {
      this.updated.open();
      await this.release.opened;
    }
  }
}

/**
 * Ada owns a project in Postgres whose campaign is funded, with Grace and Linus working in it,
 * and Ada asked to cancel it.
 */
async function asked() {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const unitOfWork = new PostgresUnitOfWork(db, silentLogger);
  const clock = new FixedClock('2027-02-01T10:00:00.000Z');
  const ids = new UuidV7Generator(() => clock.now().getTime());
  const users = new PostgresUserRepository(unitOfWork);
  const projects = new PostgresProjectRepository(unitOfWork);
  const memberships = new PostgresMembershipRepository(unitOfWork);
  const campaigns = new PostgresCampaignRepository(unitOfWork);
  const cancelRequests = new HeldCancelRequests(unitOfWork);
  const events = new EventRecorder({
    outbox: new PostgresOutboxRepository(unitOfWork),
    ids,
    clock,
  });
  const service = new CancelRequestService({
    unitOfWork,
    authz: new Authz({ projects, memberships }),
    projects,
    memberships,
    campaigns,
    agreements: new PostgresAgreementRepository(unitOfWork),
    ledger: new PostgresLedgerRepository(unitOfWork),
    cancelRequests,
    lapser: new CancelRequestLapser({ cancelRequests, events, clock }),
    costs: new CostLapser({
      costs: new PostgresCostRepository(unitOfWork),
      canceller: new ContributionCanceller({
        costs: new PostgresCostRepository(unitOfWork),
        contributions: new PostgresContributionRepository(unitOfWork),
        jobs: new MemoryJobQueue({ clock, ids, logger: silentLogger, queues: [] }),
        history: new CostHistory({
          changes: new PostgresCostChangeRepository(unitOfWork),
          ids,
        }),
      }),
      events,
      clock,
    }),
    jobs: new MemoryJobQueue({ clock, ids, logger: silentLogger, queues: [refundSalesJob] }),
    warnings: new PostgresShipByWarningRepository(unitOfWork),
    proposals: new ProposalCanceller({
      terms: new PostgresTermsRepository(unitOfWork),
      events,
      clock,
    }),
    ids,
    events,
    clock,
    logger: silentLogger,
  });

  const at = new Date('2026-11-01T10:00:00.000Z');
  const person = async (name: string): Promise<Actor> => {
    const id = randomUUID();
    await users.provision({
      id,
      clerkUserId: `user_${id}`,
      email: null,
      emailVerified: false,
      displayName: name,
      avatarUrl: null,
      timezone: 'UTC',
      clerkUpdatedAt: null,
      createdAt: at,
    });
    return { userId: id, via: 'web' };
  };
  const [ada, grace, linus] = [await person('ada'), await person('grace'), await person('linus')];
  const projectId = randomUUID();
  const campaignId = randomUUID();
  await unitOfWork.run(async () => {
    await projects.insert({
      id: projectId,
      title: 'Night Market',
      description: null,
      pitchVideoUrl: null,
      plan: null,
      pageStatus: 'draft',
      pageToken: null,
      pageOpenedAt: null,
      pageClosedAt: null,
      timezone: 'UTC',
      status: 'active',
      activatedAt: at,
      completedAt: null,
      cancelledAt: null,
      createdBy: ada.userId,
      createdAt: at,
      updatedAt: at,
      version: 2,
    });
    for (const [index, { userId }, role] of [
      [1, ada, 'owner'],
      [2, grace, 'member'],
      [3, linus, 'member'],
    ] as const) {
      await memberships.insert({
        id: randomUUID(),
        projectId,
        userId,
        role,
        roleId: null,
        refCode: `CANCEL0${String(index)}`,
        showOnPage: false,
        joinedAt: at,
        leftAt: null,
      });
    }
    const deadline = new Date('2026-12-01T18:00:00.000Z');
    await campaigns.insert({
      id: campaignId,
      projectId,
      status: 'funded',
      goalCents: 5_000,
      deadline,
      sourceKey: 'backing',
      currency: 'usd',
      launchedAt: at,
      launchedBy: ada.userId,
      collectUntil: new Date('2026-12-08T18:00:00.000Z'),
      endedAt: deadline,
      endedBy: null,
      settledAt: new Date('2026-12-08T18:05:00.000Z'),
      rewards: [],
      version: 5,
      createdBy: ada.userId,
      createdAt: at,
      updatedAt: new Date('2026-12-08T18:05:00.000Z'),
    });
  });
  const { request } = await service.request(ada, projectId, { reason: 'We stopped.' });
  clock.advance({ hours: 1 });

  const approve = (actor: Actor) => service.approve(actor, projectId, { requestId: request.id });

  /**
   * Starts `first`, lets it save its approval and hold the project's lock, starts `second` a second
   * later, which waits on that lock, then lets the first finish.
   */
  async function race(first: () => Promise<unknown>, second: () => Promise<unknown>) {
    const firstDone = first();
    await cancelRequests.updated.opened;
    clock.advance({ seconds: 1 });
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
    cancelRequests.release.open();
    return Promise.allSettled([firstDone, secondDone]);
  }

  /** The project's events recorded, in order. */
  async function recorded(): Promise<string[]> {
    const rows = await db.execute<{ type: string }>(
      sql`select type from outbox_events where project_id = ${projectId} order by position`,
    );
    return rows.rows.map(({ type }) => type);
  }

  return {
    service,
    projects,
    campaigns,
    projectId,
    campaignId,
    request,
    ada,
    grace,
    linus,
    approve,
    race,
    recorded,
  };
}

describe('cancelling a funded project in Postgres (#99)', () => {
  it('cancels it once when the last two approve at the same time', async () => {
    const {
      service,
      projects,
      campaigns,
      projectId,
      campaignId,
      ada,
      grace,
      linus,
      approve,
      race,
      recorded,
    } = await asked();

    const [first, second] = await race(
      () => approve(grace),
      () => approve(linus),
    );

    expect(first).toMatchObject({ status: 'fulfilled', value: { awaiting: [linus.userId] } });
    // The second waited for the first, then saw its approval: it was the last.
    expect(second).toMatchObject({
      status: 'fulfilled',
      value: { request: { status: 'approved', decidedBy: linus.userId }, awaiting: [] },
    });
    const { request } = await service.get(ada, projectId);
    expect(request.approvals.map(({ userId }) => userId)).toEqual([
      ada.userId,
      grace.userId,
      linus.userId,
    ]);
    expect((await projects.get(projectId))?.status).toBe('cancelled');
    expect(await campaigns.get(campaignId)).toMatchObject({
      status: 'cancelled',
      endedBy: linus.userId,
      // It settled as funded; it settles again, as cancelled, to refund its backers.
      settledAt: null,
    });
    expect(await recorded()).toEqual([
      'project.cancel_requested',
      'project.cancel_approved',
      'project.cancel_approved',
      'project.cancelled',
    ]);
  });
});
