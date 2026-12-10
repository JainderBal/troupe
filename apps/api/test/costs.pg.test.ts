import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { type Cost, DEFAULT_COST_MAX_CENTS } from '../src/domain/costs.js';
import { fundCostJob } from '../src/jobs/contributions.js';
import type { Actor } from '../src/domain/users.js';
import { PostgresAgreementRepository } from '../src/infra/db/agreement-repository.js';
import { PostgresAssetRepository } from '../src/infra/db/asset-repository.js';
import { PostgresContributionRepository } from '../src/infra/db/contribution-repository.js';
import { PostgresCostChangeRepository } from '../src/infra/db/cost-change-repository.js';
import { PostgresCostRepository } from '../src/infra/db/cost-repository.js';
import { PostgresOutboxRepository } from '../src/infra/db/outbox-repository.js';
import {
  PostgresMembershipRepository,
  PostgresProjectRepository,
} from '../src/infra/db/project-repository.js';
import { PostgresTaskRepository } from '../src/infra/db/task-repository.js';
import { PostgresUnitOfWork } from '../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../src/infra/db/user-repository.js';
import { MemoryJobQueue } from '../src/infra/memory-job-queue.js';
import { UuidV7Generator } from '../src/infra/uuid-v7.js';
import { Authz } from '../src/services/authz.js';
import { ContributionCanceller } from '../src/services/contributions.js';
import { CostHistory } from '../src/services/cost-history.js';
import { CostService } from '../src/services/costs.js';
import { EventRecorder } from '../src/services/events.js';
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
 * Costs in Postgres, where the first change saved after one is proposed holds its unit of work
 * open, with the project's lock, until `release` opens.
 */
class HeldCosts extends PostgresCostRepository {
  readonly updated = gate();
  readonly release = gate();
  #updates = 0;

  override async update(cost: Cost): Promise<void> {
    await super.update(cost);
    this.#updates += 1;
    if (this.#updates === 1) {
      this.updated.open();
      await this.release.opened;
    }
  }
}

/**
 * Ada owns an active project in Postgres, with Grace and Linus working in it, and Grace proposed
 * what booking the studio, her task, costs: a third each.
 */
async function proposed() {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const unitOfWork = new PostgresUnitOfWork(db, silentLogger);
  const clock = new FixedClock('2027-02-01T10:00:00.000Z');
  const ids = new UuidV7Generator(() => clock.now().getTime());
  const users = new PostgresUserRepository(unitOfWork);
  const projects = new PostgresProjectRepository(unitOfWork);
  const memberships = new PostgresMembershipRepository(unitOfWork);
  const tasks = new PostgresTaskRepository(unitOfWork);
  const costs = new HeldCosts(unitOfWork);
  const contributions = new PostgresContributionRepository(unitOfWork);
  const jobs = new MemoryJobQueue({ clock, ids, logger: silentLogger, queues: [fundCostJob] });
  const history = new CostHistory({ changes: new PostgresCostChangeRepository(unitOfWork), ids });
  const service = new CostService({
    unitOfWork,
    authz: new Authz({ projects, memberships }),
    costs,
    tasks,
    memberships,
    agreements: new PostgresAgreementRepository(unitOfWork),
    maxCents: DEFAULT_COST_MAX_CENTS,
    contributions,
    canceller: new ContributionCanceller({ costs, contributions, jobs, history }),
    jobs,
    history,
    assets: new PostgresAssetRepository(unitOfWork),
    ids,
    events: new EventRecorder({ outbox: new PostgresOutboxRepository(unitOfWork), ids, clock }),
    clock,
    logger: silentLogger,
  });

  const at = new Date('2027-01-01T10:00:00.000Z');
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
  const taskId = randomUUID();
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
        refCode: `COSTS00${String(index)}`,
        showOnPage: false,
        joinedAt: new Date(at.getTime() + index * 60_000),
        leftAt: null,
      });
    }
    await tasks.insert({
      id: taskId,
      projectId,
      number: 1,
      title: 'Book the studio',
      description: null,
      kind: 'work',
      assigneeId: null,
      dueDate: null,
      status: 'todo',
      blockedReason: null,
      doneAt: null,
      priority: 'normal',
      labels: [],
      rank: 'i',
      deliverableKey: null,
      requiresReview: false,
      createdBy: grace.userId,
      createdAt: at,
      updatedAt: at,
      version: 1,
    });
  });
  const { cost } = await service.propose(grace, projectId, {
    taskId,
    purpose: 'Studio rental',
    totalCents: 30_000,
    deadline: new Date(clock.now().getTime() + 14 * 24 * 60 * 60_000),
    shares: [ada, grace, linus].map(({ userId }) => ({ userId, amountCents: 10_000 })),
  });
  clock.advance({ hours: 1 });

  /**
   * Starts `first`, lets it save its change and hold the project's lock, starts `second` a second
   * later, which waits on that lock, then lets the first finish.
   */
  async function race(first: () => Promise<unknown>, second: () => Promise<unknown>) {
    const firstDone = first();
    await costs.updated.opened;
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
    costs.release.open();
    return Promise.allSettled([firstDone, secondDone]);
  }

  /** The project's events recorded, in order. */
  async function recorded(): Promise<string[]> {
    const rows = await db.execute<{ type: string }>(
      sql`select type from outbox_events where project_id = ${projectId} order by position`,
    );
    return rows.rows.map(({ type }) => type);
  }

  return { service, costs, projectId, cost, ada, grace, linus, race, recorded };
}

describe('shared costs in Postgres (#42)', () => {
  it('approves a cost once when the last two approve at the same time', async () => {
    const { service, costs, projectId, cost, ada, grace, linus, race, recorded } = await proposed();

    const [first, second] = await race(
      () => service.approve(ada, projectId, cost.id, { version: 1 }),
      () => service.approve(linus, projectId, cost.id, { version: 1 }),
    );

    expect(first).toMatchObject({ status: 'fulfilled', value: { awaiting: [linus.userId] } });
    // The second waited for the first, then saw its approval: it was the last.
    expect(second).toMatchObject({
      status: 'fulfilled',
      value: { cost: { status: 'approved', decidedBy: linus.userId }, awaiting: [] },
    });
    expect((await costs.get(projectId, cost.id))?.approvals.map(({ userId }) => userId)).toEqual([
      grace.userId,
      ada.userId,
      linus.userId,
    ]);
    expect(await recorded()).toEqual([
      'cost.proposed',
      'cost.member_approved',
      'cost.member_approved',
      'cost.approved',
    ]);
  });

  it('refuses an approval of the version a counter-offer replaced meanwhile', async () => {
    const { service, costs, projectId, cost, ada, linus, race, recorded } = await proposed();

    const [first, second] = await race(
      () => service.counter(ada, projectId, cost.id, { basedOnVersion: 1, purpose: 'Stage' }),
      () => service.approve(linus, projectId, cost.id, { version: 1 }),
    );

    expect(first).toMatchObject({ status: 'fulfilled', value: { cost: { version: 2 } } });
    expect(second).toMatchObject({
      status: 'rejected',
      reason: { code: 'cost_version_superseded', details: { version: 2 } },
    });
    expect(await costs.get(projectId, cost.id)).toMatchObject({
      version: 2,
      status: 'open',
      approvals: [{ userId: ada.userId }],
    });
    expect(await recorded()).toEqual(['cost.proposed', 'cost.countered']);
  });
});
