import { type FieldError, Validation } from '../domain/errors.js';
import { isUuid } from '../domain/ids.js';
import { type Page, pageRequest, timeCursor, timePosition, toPage } from '../domain/pagination.js';
import {
  accepted,
  assertPending,
  MAX_PROPOSALS_AT_ONCE,
  type ProposalFields,
  type ProposalInput,
  parseProposal,
  parseRejectReason,
  rejected,
  type TaskProposal,
  type TaskProposalStatus,
  titleKey,
} from '../domain/task-proposals.js';
import { type Task, type TaskFields, taskRef } from '../domain/tasks.js';
import type { Actor } from '../domain/users.js';
import { FIRST_VERSION } from '../domain/versioning.js';
import { inWorkspace } from '../domain/policies.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { Logger } from '../ports/logger.js';
import type { ChatRepository } from '../repositories/chat.js';
import type { MembershipRepository } from '../repositories/projects.js';
import {
  taskProposalNotFound,
  type TaskProposalRepository,
} from '../repositories/task-proposals.js';
import type { TaskRepository } from '../repositories/tasks.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import { assertAllowed, type Authz } from './authz.js';
import type { ChatService } from './chat.js';
import type { EventRecorder } from './events.js';
import type { TaskService } from './tasks.js';

export interface TaskProposalServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly authz: Authz;
  readonly proposals: TaskProposalRepository;
  readonly tasks: TaskRepository;
  readonly chat: ChatRepository;
  readonly memberships: MembershipRepository;
  /** The board's own rules make an accepted proposal's task. */
  readonly board: TaskService;
  /** And chat's own rules post Troupe's notice of it. */
  readonly notices: ChatService;
  readonly events: EventRecorder;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  readonly logger: Logger;
}

/** A proposal, and the open tasks it may repeat while it is pending. */
export interface ProposalView {
  readonly proposal: TaskProposal;
  /** The project's open tasks with the same title, regardless of case: maybe the same work. */
  readonly duplicates: readonly Task[];
}

export interface ProposalsInput {
  /** Only proposals in this state. */
  readonly status?: TaskProposalStatus | null;
  readonly limit?: number;
  readonly cursor?: string | null;
}

/** What accepting may change on the way: any of the task's fields; left out, the proposal's. */
export type AcceptInput = Omit<TaskFields, 'blockedReason'>;

export interface AcceptedProposal {
  readonly proposal: TaskProposal;
  readonly task: Task;
}

export interface RejectInput {
  readonly reason?: string | null;
}

/**
 * Task proposals (#29): work someone's Claude Code read in the chat and suggests. Agents and
 * people propose; deciding is making a task, so it takes `task.create`, which agents never have.
 * Accepting makes the task by the board's rules, with any edits, and Troupe says so in the
 * project's channel. Decisions run under the project's row lock and happen once.
 */
export class TaskProposalService {
  readonly #deps: TaskProposalServiceDeps;

  constructor(deps: TaskProposalServiceDeps) {
    this.#deps = deps;
  }

  /**
   * Proposes up to `MAX_PROPOSALS_AT_ONCE` tasks at once, all or none. A suggested assignee must
   * be a member, and each source message one in the project's channel or a task's thread: every
   * member decides on a proposal, so it names nothing they cannot read, such as a lane's messages.
   * Each comes back with the open tasks it may repeat.
   *
   * @throws Validation `task_proposal_invalid`, with field errors under `proposals.<index>`
   */
  async propose(
    actor: Actor,
    projectId: string,
    inputs: readonly ProposalInput[],
  ): Promise<ProposalView[]> {
    const parsed = parseAll(inputs);
    const { unitOfWork, authz, proposals, events, ids, clock, logger } = this.#deps;
    const made = await unitOfWork.run(async () => {
      const access = await authz.access(actor, projectId, { forUpdate: true });
      assertAllowed(actor, access, 'task.propose');
      const errors = [
        ...(await this.#unknownAssignees(projectId, parsed)),
        ...(await this.#unknownSources(projectId, parsed)),
      ];
      if (errors.length > 0) throw proposalsInvalid(errors);
      const now = clock.now();
      const rows = parsed.map((fields): TaskProposal => ({
        ...fields,
        id: ids.next(),
        projectId,
        status: 'pending',
        proposedBy: actor.userId,
        via: actor.via,
        createdAt: now,
        decidedBy: null,
        decidedAt: null,
        taskId: null,
        rejectReason: null,
        version: FIRST_VERSION,
      }));
      for (const row of rows) await proposals.insert(row);
      await events.record(
        ...rows.map((row) => ({
          type: 'task_proposal.created',
          projectId,
          actor,
          audience: { kind: 'members' as const },
          payload: { taskProposalId: row.id, title: row.title },
        })),
      );
      return rows;
    });
    logger.info({ projectId, count: made.length }, 'tasks proposed');
    return this.#views(projectId, made);
  }

  /**
   * A page of the project's proposals, newest first, in one state when asked. Pending ones come
   * with the open tasks they may repeat.
   *
   * @throws Validation `invalid_cursor`
   */
  async list(
    actor: Actor,
    projectId: string,
    input: ProposalsInput = {},
  ): Promise<Page<ProposalView>> {
    const { authz, proposals } = this.#deps;
    await authz.require(actor, projectId, 'workspace.read');
    const page = pageRequest(input);
    const rows = await proposals.list(projectId, {
      status: input.status ?? null,
      before: page.after === null ? null : timePosition(page.after),
      limit: page.limit,
    });
    const listed = toPage(rows, page.limit, timeCursor);
    return { ...listed, items: await this.#views(projectId, listed.items) };
  }

  /**
   * Accepts a pending proposal: the task is made by the board's rules from the proposal, with
   * any edits, and Troupe says so in the project's channel.
   *
   * @throws NotFound `task_proposal_not_found`
   * @throws InvalidState `task_proposal_decided`
   * @throws Validation `task_invalid` from the board, such as an assignee who left since
   */
  async accept(
    actor: Actor,
    projectId: string,
    proposalId: string,
    edits: AcceptInput = {},
  ): Promise<AcceptedProposal> {
    const { unitOfWork, authz, proposals, board, notices, events, clock, logger } = this.#deps;
    const result = await unitOfWork.run(async () => {
      const access = await authz.access(actor, projectId, { forUpdate: true });
      assertAllowed(actor, access, 'task.create');
      const proposal = await this.#proposal(projectId, proposalId);
      assertPending(proposal);
      const task = await board.create(actor, projectId, {
        ...edits,
        title: edits.title ?? proposal.title,
        description: edits.description === undefined ? proposal.description : edits.description,
        kind: edits.kind ?? proposal.kind,
        assigneeId:
          edits.assigneeId === undefined ? proposal.suggestedAssigneeId : edits.assigneeId,
        dueDate: edits.dueDate === undefined ? proposal.dueDate : edits.dueDate,
      });
      const decided = accepted(proposal, task.id, { by: actor.userId, at: clock.now() });
      await proposals.update(decided);
      await events.record({
        type: 'task_proposal.accepted',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: {
          taskProposalId: proposal.id,
          taskId: task.id,
          title: task.title,
          proposedBy: proposal.proposedBy,
        },
      });
      await notices.announce(
        actor,
        projectId,
        `${taskRef(task)} "${task.title}" is on the board, from a proposal.`,
      );
      return { proposal: decided, task };
    });
    logger.info({ projectId, proposalId, taskId: result.task.id }, 'task proposal accepted');
    return result;
  }

  /**
   * Rejects a pending proposal, with a reason when one is given.
   *
   * @throws NotFound `task_proposal_not_found`
   * @throws InvalidState `task_proposal_decided`
   * @throws Validation `task_proposal_invalid` (`reason_too_long`)
   */
  async reject(
    actor: Actor,
    projectId: string,
    proposalId: string,
    input: RejectInput = {},
  ): Promise<TaskProposal> {
    const reason = parseRejectReason(input.reason);
    const { unitOfWork, authz, proposals, events, clock, logger } = this.#deps;
    const decided = await unitOfWork.run(async () => {
      const access = await authz.access(actor, projectId, { forUpdate: true });
      assertAllowed(actor, access, 'task.create');
      const proposal = await this.#proposal(projectId, proposalId);
      const result = rejected(proposal, reason, { by: actor.userId, at: clock.now() });
      await proposals.update(result);
      await events.record({
        type: 'task_proposal.rejected',
        projectId,
        actor,
        audience: { kind: 'members' },
        payload: {
          taskProposalId: proposal.id,
          title: proposal.title,
          proposedBy: proposal.proposedBy,
        },
      });
      return result;
    });
    logger.info({ projectId, proposalId }, 'task proposal rejected');
    return decided;
  }

  async #proposal(projectId: string, proposalId: string): Promise<TaskProposal> {
    const proposal = isUuid(proposalId)
      ? await this.#deps.proposals.get(projectId, proposalId)
      : null;
    if (proposal === null) throw taskProposalNotFound();
    return proposal;
  }

  /** Suggested assignees who are not current members of the project. */
  async #unknownAssignees(
    projectId: string,
    parsed: readonly ProposalFields[],
  ): Promise<FieldError[]> {
    const errors: FieldError[] = [];
    for (const [index, { suggestedAssigneeId }] of parsed.entries()) {
      if (suggestedAssigneeId === null) continue;
      const membership = await this.#deps.memberships.get(projectId, suggestedAssigneeId);
      // Someone still joining (#94) takes work once the terms that name them are agreed.
      if (membership === null || !inWorkspace(membership.role)) {
        errors.push({
          path: `proposals.${String(index)}.suggestedAssigneeId`,
          code: 'not_a_member',
          message: 'Suggest a current member of the project.',
        });
      }
    }
    return errors;
  }

  /**
   * Source messages that are not in the project's channel or one of its task threads, which
   * every member sees. A lane's, the proposer's own included, are as unknown as missing ones, so
   * nobody learns of a message in someone else's lane.
   */
  async #unknownSources(
    projectId: string,
    parsed: readonly ProposalFields[],
  ): Promise<FieldError[]> {
    const { chat } = this.#deps;
    const wanted = [...new Set(parsed.flatMap(({ sourceMessageIds }) => sourceMessageIds))];
    if (wanted.length === 0) return [];
    const found = await chat.findMessages(projectId, wanted);
    const channelIds = [...new Set(found.map(({ channelId }) => channelId))];
    const channels = await Promise.all(channelIds.map((id) => chat.getChannel(projectId, id)));
    const shared = new Set(
      channels.flatMap((channel) =>
        channel !== null && channel.kind !== 'lane' ? [channel.id] : [],
      ),
    );
    const seen = new Set(found.flatMap(({ id, channelId }) => (shared.has(channelId) ? [id] : [])));
    return parsed.flatMap(({ sourceMessageIds }, index) => {
      const unknown = sourceMessageIds.filter((id) => !seen.has(id));
      return unknown.length === 0
        ? []
        : [
            {
              path: `proposals.${String(index)}.sourceMessageIds`,
              code: 'message_unknown',
              message:
                "Name messages in the project's channel or a task's thread: " +
                `${unknown.join(', ')} ${unknown.length === 1 ? 'is' : 'are'} not.`,
            },
          ];
    });
  }

  /** Each proposal with the open tasks it may repeat, while it is pending. */
  async #views(projectId: string, rows: readonly TaskProposal[]): Promise<ProposalView[]> {
    const pending = rows.filter(({ status }) => status === 'pending');
    const matches = await this.#deps.tasks.findOpenByTitles(
      projectId,
      pending.map(({ title }) => title),
    );
    return rows.map((proposal) => ({
      proposal,
      duplicates:
        proposal.status === 'pending'
          ? matches.filter((task) => titleKey(task.title) === titleKey(proposal.title))
          : [],
    }));
  }
}

/**
 * Checks every proposal of a call, reporting all problems at once under `proposals.<index>`.
 *
 * @throws Validation `task_proposal_invalid`
 */
function parseAll(inputs: readonly ProposalInput[]): ProposalFields[] {
  if (inputs.length === 0 || inputs.length > MAX_PROPOSALS_AT_ONCE) {
    const message = `Propose from 1 to ${String(MAX_PROPOSALS_AT_ONCE)} tasks at once.`;
    throw proposalsInvalid([{ path: 'proposals', code: 'proposal_count', message }]);
  }
  const errors: FieldError[] = [];
  const parsed = inputs.flatMap((input, index) => {
    try {
      return [parseProposal(input)];
    } catch (error) {
      if (!(error instanceof Validation)) throw error;
      errors.push(
        ...error.fieldErrors.map((field) => ({
          ...field,
          path: `proposals.${String(index)}.${field.path}`,
        })),
      );
      return [];
    }
  });
  if (errors.length > 0) throw proposalsInvalid(errors);
  return parsed;
}

function proposalsInvalid(errors: readonly FieldError[]): Validation {
  const message = errors.length === 1 ? errors[0]!.message : 'Some proposals are not valid.';
  return new Validation('task_proposal_invalid', message, errors);
}
