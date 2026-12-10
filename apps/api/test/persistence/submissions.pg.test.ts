import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { sqlStateOf } from '../../src/infra/db/errors.js';
import { PostgresProjectRepository } from '../../src/infra/db/project-repository.js';
import { PostgresSubmissionRepository } from '../../src/infra/db/submission-repository.js';
import { PostgresTaskRepository } from '../../src/infra/db/task-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { PostgresUserRepository } from '../../src/infra/db/user-repository.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { cascadesWithoutIndex } from '../support/schema.js';
import { submissionContract } from './submissions.contract.js';

const testDatabase = useTestDatabase();

async function harness() {
  const { db } = testDatabase.database;
  await db.execute('truncate users cascade');
  const unitOfWork = new PostgresUnitOfWork(db, silentLogger);
  return {
    submissions: new PostgresSubmissionRepository(unitOfWork),
    users: new PostgresUserRepository(unitOfWork),
    projects: new PostgresProjectRepository(unitOfWork),
    tasks: new PostgresTaskRepository(unitOfWork),
  };
}

submissionContract('postgres', harness);

const CUT = 'https://youtu.be/nightmarket';

/** A Postgres array literal of `values`. */
const array = (values: readonly string[]) => `{${values.join(',')}}`;

describe('submissions in Postgres', () => {
  it('refuse a status, withdrawal, revision, review, escalation, review request, Claude Code review or review policy outside the rules', async () => {
    const { users, projects, tasks } = await harness();
    const { db } = testDatabase.database;
    const at = new Date('2026-12-09T10:00:00.000Z');
    const userId = randomUUID();
    await users.provision({
      id: userId,
      clerkUserId: `user_${userId}`,
      email: null,
      emailVerified: false,
      displayName: 'Creator',
      avatarUrl: null,
      timezone: 'UTC',
      clerkUpdatedAt: null,
      createdAt: at,
    });
    const projectId = randomUUID();
    await projects.insert({
      id: projectId,
      title: 'Submissions',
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
      createdBy: userId,
      createdAt: at,
      updatedAt: at,
      version: 1,
    });
    const taskId = randomUUID();
    await tasks.insert({
      id: taskId,
      projectId,
      number: 1,
      title: 'Cut the trailer',
      description: null,
      kind: 'work',
      assigneeId: userId,
      dueDate: null,
      status: 'in_review',
      blockedReason: null,
      doneAt: null,
      priority: 'normal',
      labels: [],
      rank: 'i',
      deliverableKey: null,
      requiresReview: true,
      createdBy: userId,
      createdAt: at,
      updatedAt: at,
      version: 1,
    });

    const refused = async (statement: ReturnType<typeof sql>): Promise<string | undefined> => {
      try {
        await db.execute(statement);
        return undefined;
      } catch (error) {
        return sqlStateOf(error);
      }
    };
    const submission = (
      status: string,
      reason: string | null,
      { id = randomUUID(), revision = 1, version = 1, key = null as string | null } = {},
    ) => sql`
      insert into submissions
        (id, project_id, task_id, deliverable_key, submitted_by, status, current_revision,
         withdrawn_reason, created_at, updated_at, version)
      values (${id}, ${projectId}, ${taskId}, ${key}, ${userId}, ${status}, ${revision},
              ${reason}, ${at}, ${at}, ${version})`;
    expect(await refused(submission('sent', null))).toBe('23514');
    expect(await refused(submission('withdrawn', null))).toBe('23514');
    expect(await refused(submission('open', 'withdrawn'))).toBe('23514');
    expect(await refused(submission('withdrawn', 'lost'))).toBe('23514');
    expect(await refused(submission('open', null, { revision: 0 }))).toBe('23514');
    expect(await refused(submission('open', null, { version: 0 }))).toBe('23514');
    expect(await refused(submission('open', null, { key: '' }))).toBe('23514');
    const submissionId = randomUUID();
    expect(await refused(submission('open', null, { id: submissionId }))).toBeUndefined();
    // One under way per task.
    expect(await refused(submission('changes_requested', null))).toBe('23505');
    expect(await refused(submission('withdrawn', 'submitter_left'))).toBeUndefined();
    expect(await refused(submission('approved', null))).toBeUndefined();

    const revision = (
      number: number,
      { note = null as string | null, links = [CUT], files = [] as string[], via = 'web' } = {},
    ) => sql`
      insert into submission_revisions
        (submission_id, number, note, links, asset_ids, via, submitted_at)
      values (${submissionId}, ${number}, ${note}, ${array(links)}::text[],
              ${array(files)}::uuid[], ${via}, ${at})`;
    const many = (n: number) => Array.from({ length: n }, (_, i) => `${CUT}-${String(i)}`);
    expect(await refused(revision(0))).toBe('23514');
    expect(await refused(revision(1, { note: '' }))).toBe('23514');
    expect(await refused(revision(1, { links: [] }))).toBe('23514');
    expect(await refused(revision(1, { links: many(21) }))).toBe('23514');
    expect(
      await refused(revision(1, { files: Array.from({ length: 21 }, () => randomUUID()) })),
    ).toBe('23514');
    expect(await refused(revision(1, { via: 'system' }))).toBe('23514');
    // A file alone is proof.
    expect(await refused(revision(1, { links: [], files: [randomUUID()] }))).toBeUndefined();
    expect(await refused(revision(2, { links: many(20), via: 'claude_code' }))).toBeUndefined();
    expect(await refused(revision(2))).toBe('23505');

    const review = ({
      number = 1,
      decision = 'approve',
      comment = null as string | null,
      self = false,
      reviewer = userId,
    } = {}) => sql`
      insert into submission_reviews
        (id, submission_id, revision, reviewer_id, decision, comment, self_approval, created_at)
      values (${randomUUID()}, ${submissionId}, ${number}, ${reviewer}, ${decision}, ${comment},
              ${self}, ${at})`;
    expect(await refused(review({ decision: 'reject' }))).toBe('23514');
    expect(await refused(review({ number: 0 }))).toBe('23514');
    expect(await refused(review({ comment: '' }))).toBe('23514');
    // Asking for changes says which, and is nobody's own approval.
    expect(await refused(review({ decision: 'request_changes' }))).toBe('23514');
    expect(
      await refused(review({ decision: 'request_changes', comment: 'Shorter.', self: true })),
    ).toBe('23514');
    // Of a revision that exists, by someone who does.
    expect(await refused(review({ number: 3 }))).toBe('23503');
    expect(await refused(review({ reviewer: randomUUID() }))).toBe('23503');
    expect(await refused(review({ self: true }))).toBeUndefined();
    // One approval of a revision per owner; asking for changes again is no approval.
    expect(await refused(review())).toBe('23505');
    expect(await refused(review({ number: 2 }))).toBeUndefined();
    for (const comment of ['Shorter.', 'Shorter still.']) {
      expect(await refused(review({ decision: 'request_changes', comment }))).toBeUndefined();
    }

    // Escalations (#35): of a revision that exists, once, overriding 1 to 20 codes.
    const escalation = ({ number = 1, codes = ['deliverable_not_agreed'] } = {}) => sql`
      insert into submission_escalations (submission_id, revision, escalated_by, codes, created_at)
      values (${submissionId}, ${number}, ${userId}, ${array(codes)}::text[], ${at})`;
    expect(await refused(escalation({ codes: [] }))).toBe('23514');
    expect(
      await refused(
        escalation({ codes: Array.from({ length: 21 }, (_, i) => `code_${String(i)}`) }),
      ),
    ).toBe('23514');
    expect(await refused(escalation({ number: 3 }))).toBe('23503');
    expect(await refused(escalation())).toBeUndefined();
    expect(await refused(escalation())).toBe('23505');
    expect(await refused(escalation({ number: 2 }))).toBeUndefined();

    // Requests for Claude Code reviews: one per submission.
    const reviewRequest = (submission: string) => sql`
      insert into agent_review_requests (id, submission_id, requested_by, created_at)
      values (${randomUUID()}, ${submission}, ${userId}, ${at})`;
    expect(await refused(reviewRequest(randomUUID()))).toBe('23503');
    expect(await refused(reviewRequest(submissionId))).toBeUndefined();
    expect(await refused(reviewRequest(submissionId))).toBe('23505');

    // Claude Code reviews: of a revision that exists, once per member, a failing one saying why.
    const finding = {
      source: 'agent',
      severity: 'warning',
      code: 'audio_clipping',
      message: 'Clips at 0:42.',
      target: null,
    };
    const agentReview = ({
      number = 1,
      verdict = 'pass',
      findings = [] as unknown,
      reviewer = userId,
    } = {}) => sql`
      insert into agent_reviews
        (id, submission_id, revision, reviewer_id, verdict, findings, created_at)
      values (${randomUUID()}, ${submissionId}, ${number}, ${reviewer}, ${verdict},
              ${JSON.stringify(findings)}::jsonb, ${at})`;
    expect(await refused(agentReview({ verdict: 'maybe' }))).toBe('23514');
    expect(await refused(agentReview({ number: 0 }))).toBe('23514');
    expect(await refused(agentReview({ verdict: 'fail' }))).toBe('23514');
    expect(
      await refused(agentReview({ findings: Array.from({ length: 21 }, () => finding) })),
    ).toBe('23514');
    expect(await refused(agentReview({ findings: { finding } }))).toBe('23514');
    expect(await refused(agentReview({ number: 3 }))).toBe('23503');
    expect(await refused(agentReview({ reviewer: randomUUID() }))).toBe('23503');
    expect(await refused(agentReview({ verdict: 'fail', findings: [finding] }))).toBeUndefined();
    expect(await refused(agentReview())).toBe('23505');
    expect(await refused(agentReview({ number: 2 }))).toBeUndefined();

    const policy = (version: number, approvals: number) => sql`
      insert into review_policies
        (project_id, required_owner_approvals, allow_sole_owner_self_approval, updated_by,
         updated_at, version)
      values (${projectId}, ${approvals}, true, ${userId}, ${at}, ${version})`;
    expect(await refused(policy(1, 1))).toBe('23514');
    expect(await refused(policy(2, 0))).toBe('23514');
    expect(await refused(policy(2, 11))).toBe('23514');
    expect(await refused(policy(2, 10))).toBeUndefined();
  });

  it('can delete a project or a task without scanning for their submissions', async () => {
    expect(
      await cascadesWithoutIndex(testDatabase.database, [
        'review_policies',
        'submissions',
        'submission_revisions',
        'submission_reviews',
        'submission_escalations',
        'agent_review_requests',
        'agent_reviews',
      ]),
    ).toEqual([]);
  });
});
