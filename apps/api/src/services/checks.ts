import {
  assertEscalatable,
  blockingCodes,
  type Escalation,
  type Finding,
  newEscalation,
  ruleFindings,
} from '../domain/checks.js';
import { isUuid } from '../domain/ids.js';
import { type Submission, submissionNotFound } from '../domain/submissions.js';
import type { Task } from '../domain/tasks.js';
import type { Deliverable } from '../domain/terms.js';
import type { Actor, User } from '../domain/users.js';
import type { Clock } from '../ports/clock.js';
import type { Logger } from '../ports/logger.js';
import type { AgreementRepository } from '../repositories/agreements.js';
import type { ProjectRepository } from '../repositories/projects.js';
import type { SubmissionRepository } from '../repositories/submissions.js';
import { taskNotFound, type TaskRepository } from '../repositories/tasks.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { UserRepository } from '../repositories/users.js';
import { assertAllowed, type Authz, projectNotFound } from './authz.js';
import type { EventRecorder } from './events.js';
import type { ApprovalSettler, SubmissionSummary } from './submissions.js';

export interface ChecksDeps {
  readonly submissions: SubmissionRepository;
  readonly tasks: TaskRepository;
  readonly projects: ProjectRepository;
  readonly agreements: AgreementRepository;
}

/** What the rules find in a submission's latest revision now, and whether that holds approval. */
export interface CheckState {
  /** The latest revision, which the rules read. */
  readonly revision: number;
  /**
   * The agreed deliverable it counts for, as the agreement in force has it; null when it counts
   * for none, or for one the agreement doesn't have.
   */
  readonly deliverable: Deliverable | null;
  readonly findings: readonly Finding[];
  /** The codes of the rules' blocking findings, each once. */
  readonly blocking: readonly string[];
  /** Its submitter's escalation of the latest revision, or null. */
  readonly escalation: Escalation | null;
  /** Whether approval waits: something blocks it and its submitter hasn't escalated it. */
  readonly held: boolean;
}

/** The checks on one of a project's submissions, with its task. */
export type ProjectChecks = (submission: Submission, task: Task) => Promise<CheckState>;

/**
 * Troupe's rule checks at work (#35). They read a submission's latest revision as things stand,
 * against the agreement in force and the approved work, in the project's time zone; nothing is
 * stored, so a new revision or a new agreement shows at once.
 */
export class Checks {
  readonly #deps: ChecksDeps;

  constructor(deps: ChecksDeps) {
    this.#deps = deps;
  }

  /** The checks on a project's work, reading its agreement, approved work and time zone once. */
  async forProject(projectId: string): Promise<ProjectChecks> {
    const { submissions, projects, agreements } = this.#deps;
    const project = await projects.get(projectId);
    if (project === null) throw projectNotFound();
    const agreement = await agreements.current(projectId);
    const approved = await submissions.approved(projectId);
    return async (submission, task) => {
      // A submission has each of its revisions, and its latest is first.
      const [revision] = await submissions.revisions(submission.id);
      const findings = ruleFindings({
        submission,
        revision: revision!,
        task,
        deliverables: agreement?.deliverables ?? null,
        approved,
        timezone: project.timezone,
      });
      const blocking = blockingCodes(findings);
      const escalation = await submissions.escalation(submission.id, submission.currentRevision);
      const key = submission.deliverableKey;
      return {
        revision: submission.currentRevision,
        deliverable:
          key === null
            ? null
            : (agreement?.deliverables.find((agreed) => agreed.key === key) ?? null),
        findings,
        blocking,
        escalation,
        held: blocking.length > 0 && escalation === null,
      };
    };
  }

  /** The checks on one submission now. */
  async of(submission: Submission, task: Task): Promise<CheckState> {
    return (await this.forProject(submission.projectId))(submission, task);
  }
}

export interface CheckServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly authz: Authz;
  readonly submissions: SubmissionRepository;
  readonly tasks: TaskRepository;
  readonly users: UserRepository;
  readonly checks: Checks;
  /** An escalation may let the approvals already given approve the work. */
  readonly approvals: ApprovalSettler;
  readonly events: EventRecorder;
  readonly clock: Clock;
  readonly logger: Logger;
}

/** A submission's checks, with who escalated it, if anyone did. */
export interface ChecksView extends CheckState {
  readonly submissionId: string;
  readonly escalatedBy: User | null;
}

/** What an escalation did: the submission as it is now, which may be approved, and its checks. */
export interface EscalationOutcome {
  readonly submission: SubmissionSummary;
  readonly checks: ChecksView;
}

/**
 * The checks on a delivery (#35), for the people who work in the project, and its submitter's
 * escalation of what the rules hold back. Owners then approve it or ask for changes as usual.
 */
export class CheckService {
  readonly #deps: CheckServiceDeps;

  constructor(deps: CheckServiceDeps) {
    this.#deps = deps;
  }

  /**
   * What the rules find in a submission's latest revision now.
   *
   * @throws NotFound `submission_not_found`
   */
  async findings(actor: Actor, projectId: string, submissionId: string): Promise<ChecksView> {
    const { authz, checks } = this.#deps;
    await authz.require(actor, projectId, 'workspace.read');
    const submission = await this.#submission(projectId, submissionId);
    const task = await this.#task(projectId, submission.taskId);
    return this.#view(submission, await checks.of(submission, task));
  }

  /**
   * Its submitter's ask that the owners decide on the latest revision despite the blocking
   * findings in it, by hand in the web app. Approvals already given that meet the rule then
   * approve it, as Troupe on the submitter's behalf.
   *
   * @throws NotFound `submission_not_found`
   * @throws Forbidden `not_allowed` for anyone but its submitter, or `agent_not_allowed`
   * @throws Conflict `already_escalated`
   * @throws InvalidState `submission_closed`, `changes_requested`, `nothing_to_escalate` or
   *   `project_done`
   */
  async escalate(
    actor: Actor,
    projectId: string,
    submissionId: string,
  ): Promise<EscalationOutcome> {
    const { unitOfWork, authz, submissions, checks, approvals, events, clock, logger, users } =
      this.#deps;
    const result = await unitOfWork.run(async () => {
      const access = await authz.access(actor, projectId, { forUpdate: true });
      const current = await this.#submission(projectId, submissionId);
      assertAllowed(actor, access, 'submission.escalate', { createdBy: current.submittedBy });
      const task = await this.#task(projectId, current.taskId);
      const before = await checks.of(current, task);
      assertEscalatable(current, before.blocking, before.escalation !== null);
      const escalation = newEscalation(current, before.blocking, clock.now());
      await submissions.insertEscalation(escalation);
      await events.record({
        type: 'submission.escalated',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: {
          submissionId: current.id,
          taskId: task.id,
          title: task.title,
          revision: current.currentRevision,
          submittedBy: current.submittedBy,
          codes: [...escalation.codes],
        },
      });
      await approvals.settle(projectId, actor);
      // Settling may have approved it, and moved its task.
      const submission = (await submissions.get(projectId, current.id))!;
      const placed = await this.#task(projectId, current.taskId);
      return { submission, task: placed, checks: await checks.of(submission, placed) };
    });
    logger.info(
      { projectId, submissionId, status: result.submission.status },
      'submission escalated',
    );
    return {
      submission: {
        submission: result.submission,
        task: result.task,
        submitter: await users.get(result.submission.submittedBy),
      },
      checks: await this.#view(result.submission, result.checks),
    };
  }

  async #view(submission: Submission, state: CheckState): Promise<ChecksView> {
    const escalatedBy =
      state.escalation === null ? null : await this.#deps.users.get(state.escalation.escalatedBy);
    return { ...state, submissionId: submission.id, escalatedBy };
  }

  async #task(projectId: string, taskId: string): Promise<Task> {
    const task = await this.#deps.tasks.get(projectId, taskId);
    if (task === null) throw taskNotFound();
    return task;
  }

  async #submission(projectId: string, submissionId: string): Promise<Submission> {
    const { submissions } = this.#deps;
    const found = isUuid(submissionId) ? await submissions.get(projectId, submissionId) : null;
    if (found === null) throw submissionNotFound();
    return found;
  }
}
