import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Review } from '../src/domain/reviews.js';
import type { Actor } from '../src/domain/users.js';
import { PostgresAgreementRepository } from '../src/infra/db/agreement-repository.js';
import { PostgresOutboxRepository } from '../src/infra/db/outbox-repository.js';
import {
  PostgresMembershipRepository,
  PostgresProjectRepository,
} from '../src/infra/db/project-repository.js';
import { PostgresSubmissionRepository } from '../src/infra/db/submission-repository.js';
import { PostgresTaskRepository } from '../src/infra/db/task-repository.js';
import { PostgresUnitOfWork } from '../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../src/infra/db/user-repository.js';
import { UuidV7Generator } from '../src/infra/uuid-v7.js';
import { Authz } from '../src/services/authz.js';
import { Checks } from '../src/services/checks.js';
import { EventRecorder } from '../src/services/events.js';
import { Approvals, ReviewService } from '../src/services/reviews.js';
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
 * Submissions in Postgres, where the first review saved holds its unit of work open, with the
 * project's lock, until `release` opens.
 */
class HeldSubmissions extends PostgresSubmissionRepository {
  readonly inserted = gate();
  readonly release = gate();
  #inserts = 0;

  override async insertReview(review: Review): Promise<void> {
    await super.insertReview(review);
    this.#inserts += 1;
    if (this.#inserts === 1) {
      this.inserted.open();
      await this.release.opened;
    }
  }
}

/**
 * Ada, Alan and Linus own a project in Postgres whose review policy asks for `required`
 * approvals; Grace, a member, handed in her task's work, which is open for review.
 */
async function reviewing(required: number) {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const unitOfWork = new PostgresUnitOfWork(db, silentLogger);
  const clock = new FixedClock('2026-12-09T10:00:00.000Z');
  const ids = new UuidV7Generator(() => clock.now().getTime());
  const users = new PostgresUserRepository(unitOfWork);
  const projects = new PostgresProjectRepository(unitOfWork);
  const memberships = new PostgresMembershipRepository(unitOfWork);
  const tasks = new PostgresTaskRepository(unitOfWork);
  const submissions = new HeldSubmissions(unitOfWork);
  const agreements = new PostgresAgreementRepository(unitOfWork);
  const checks = new Checks({ submissions, tasks, projects, agreements });
  const events = new EventRecorder({
    outbox: new PostgresOutboxRepository(unitOfWork),
    ids,
    clock,
  });
  const approvals = new Approvals({
    submissions,
    tasks,
    memberships,
    checks,
    events,
    clock,
    logger: silentLogger,
  });
  const reviews = new ReviewService({
    unitOfWork,
    authz: new Authz({ projects, memberships }),
    submissions,
    tasks,
    memberships,
    agreements,
    users,
    checks,
    approvals,
    events,
    ids,
    clock,
    logger: silentLogger,
  });

  const at = clock.now();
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
  const [ada, alan, linus, grace] = [
    await person('ada'),
    await person('alan'),
    await person('linus'),
    await person('grace'),
  ];
  const projectId = randomUUID();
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
    version: 1,
  });
  for (const [index, { userId }, role] of [
    [1, ada, 'owner'],
    [2, alan, 'owner'],
    [3, linus, 'owner'],
    [4, grace, 'member'],
  ] as const) {
    await memberships.insert({
      id: randomUUID(),
      projectId,
      userId,
      role,
      roleId: null,
      refCode: `REVIEW0${String(index)}`,
      showOnPage: false,
      joinedAt: at,
      leftAt: null,
    });
  }
  await submissions.saveReviewPolicy({
    projectId,
    requiredOwnerApprovals: required,
    allowSoleOwnerSelfApproval: true,
    updatedBy: ada.userId,
    updatedAt: at,
    version: 2,
  });
  const taskId = randomUUID();
  await tasks.insert({
    id: taskId,
    projectId,
    number: 1,
    title: 'Cut the trailer',
    description: null,
    kind: 'work',
    assigneeId: grace.userId,
    dueDate: null,
    status: 'in_review',
    blockedReason: null,
    doneAt: null,
    priority: 'normal',
    labels: [],
    rank: 'i',
    deliverableKey: null,
    requiresReview: true,
    createdBy: ada.userId,
    createdAt: at,
    updatedAt: at,
    version: 1,
  });
  const submissionId = randomUUID();
  await submissions.insert(
    {
      id: submissionId,
      projectId,
      taskId,
      deliverableKey: null,
      submittedBy: grace.userId,
      status: 'open',
      currentRevision: 1,
      withdrawnReason: null,
      createdAt: at,
      updatedAt: at,
      version: 1,
    },
    {
      submissionId,
      number: 1,
      note: null,
      links: ['https://youtu.be/nightmarket'],
      assetIds: [],
      via: 'web',
      submittedAt: at,
    },
  );

  const approve = (actor: Actor) =>
    reviews.review(actor, projectId, submissionId, { revision: 1, decision: 'approve' });

  /**
   * Starts `first`, lets it save its review and hold the project's lock, starts `second`, which
   * waits on that lock, then lets the first finish.
   */
  async function race(first: () => Promise<unknown>, second: () => Promise<unknown>) {
    const firstDone = first();
    await submissions.inserted.opened;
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
    submissions.release.open();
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
    submissions,
    tasks,
    projectId,
    taskId,
    submissionId,
    ada,
    alan,
    approve,
    race,
    recorded,
  };
}

describe('reviews in Postgres', () => {
  it('approves work once when two of three owners approve it at the same moment', async () => {
    const {
      submissions,
      tasks,
      projectId,
      taskId,
      submissionId,
      ada,
      alan,
      approve,
      race,
      recorded,
    } = await reviewing(2);

    const [first, second] = await race(
      () => approve(ada),
      () => approve(alan),
    );

    // The second saw the first's approval once it had the lock, so it approved the work.
    expect(first).toMatchObject({
      status: 'fulfilled',
      value: { submission: { submission: { status: 'open' } } },
    });
    expect(second).toMatchObject({
      status: 'fulfilled',
      value: { submission: { submission: { status: 'approved' } }, approval: null },
    });
    expect(await recorded()).toEqual([
      'submission.approval_added',
      'submission.approved',
      'task.moved',
    ]);
    expect(await submissions.get(projectId, submissionId)).toMatchObject({
      status: 'approved',
      version: 2,
    });
    expect(await tasks.get(projectId, taskId)).toMatchObject({ status: 'done' });
  });

  it('refuses the same owner approving the same revision twice at the same moment', async () => {
    const { submissions, submissionId, ada, approve, race, recorded } = await reviewing(2);

    const [first, second] = await race(
      () => approve(ada),
      () => approve(ada),
    );

    expect(first.status).toBe('fulfilled');
    expect(second).toMatchObject({
      status: 'rejected',
      reason: { kind: 'conflict', code: 'already_approved' },
    });
    expect(await submissions.reviews(submissionId)).toHaveLength(1);
    expect(await recorded()).toEqual(['submission.approval_added']);
  });
});
