import { type FieldError, InvalidState, Validation } from './errors.js';
import { isUuid } from './ids.js';
import { parseTaskFields, type TaskKind } from './tasks.js';
import { cleanText, textLength } from './text.js';
import type { ActorChannel } from './users.js';

/**
 * Task proposals (#29): work someone's Claude Code read in the chat and suggests the project
 * takes on. Agents only propose; a person who may make tasks accepts one, as it is or edited,
 * which makes the task, or rejects it. Either way the decision is final.
 */
export const TASK_PROPOSAL_STATUSES = ['pending', 'accepted', 'rejected'] as const;
export type TaskProposalStatus = (typeof TASK_PROPOSAL_STATUSES)[number];

/** Proposals one call may make at once. */
export const MAX_PROPOSALS_AT_ONCE = 10;
/** Chat messages one proposal may name as where it came from. */
export const MAX_SOURCE_MESSAGES = 20;
export const MAX_REJECT_REASON_LENGTH = 500;

export interface TaskProposal {
  readonly id: string;
  readonly projectId: string;
  /** One line, as a task's title. */
  readonly title: string;
  /** Markdown, as a task's description. */
  readonly description: string | null;
  readonly kind: TaskKind;
  /** Who the proposer suggests should do it; whoever accepts it chooses in the end. */
  readonly suggestedAssigneeId: string | null;
  /** `YYYY-MM-DD`, in the project's time zone. */
  readonly dueDate: string | null;
  /** The chat messages it came from, in the order given, each once. */
  readonly sourceMessageIds: readonly string[];
  readonly status: TaskProposalStatus;
  readonly proposedBy: string;
  /** How it was proposed: through the proposer's own Claude Code, or in the web app. */
  readonly via: ActorChannel;
  readonly createdAt: Date;
  /** Who accepted or rejected it, and when; both null while it is pending. */
  readonly decidedBy: string | null;
  readonly decidedAt: Date | null;
  /** The task accepting it made; null otherwise. */
  readonly taskId: string | null;
  /** Why it was rejected, when the person said. */
  readonly rejectReason: string | null;
  readonly version: number;
}

/** A proposal as its proposer writes it. */
export interface ProposalInput {
  readonly title: string;
  readonly description?: string | null;
  readonly kind?: TaskKind;
  readonly suggestedAssigneeId?: string | null;
  readonly dueDate?: string | null;
  readonly sourceMessageIds?: readonly string[];
}

/** A proposal's fields, checked and cleaned. */
export type ProposalFields = Pick<
  TaskProposal,
  'title' | 'description' | 'kind' | 'suggestedAssigneeId' | 'dueDate' | 'sourceMessageIds'
>;

/**
 * Checks a proposal's fields by a task's own rules (title, description, due date), and its
 * source messages: ids, at most `MAX_SOURCE_MESSAGES`, each kept once. Whether the assignee is a
 * member and the messages are the project's is the service's to check.
 *
 * @throws Validation `task_proposal_invalid`, with a field error (and code) per problem
 */
export function parseProposal(input: ProposalInput): ProposalFields {
  const errors: FieldError[] = [];
  let fields: ReturnType<typeof parseTaskFields> = {};
  try {
    fields = parseTaskFields({
      title: input.title,
      description: input.description ?? null,
      dueDate: input.dueDate ?? null,
    });
  } catch (error) {
    if (!(error instanceof Validation)) throw error;
    errors.push(...error.fieldErrors);
  }
  const suggested = input.suggestedAssigneeId ?? null;
  if (suggested !== null && !isUuid(suggested)) {
    errors.push({
      path: 'suggestedAssigneeId',
      code: 'not_a_member',
      message: 'Suggest a member of the project, by their id.',
    });
  }
  const sourceMessageIds = [...new Set(input.sourceMessageIds ?? [])];
  if (sourceMessageIds.length > MAX_SOURCE_MESSAGES) {
    errors.push({
      path: 'sourceMessageIds',
      code: 'too_many_messages',
      message: `A proposal names at most ${String(MAX_SOURCE_MESSAGES)} messages.`,
    });
  } else if (!sourceMessageIds.every(isUuid)) {
    errors.push({
      path: 'sourceMessageIds',
      code: 'message_unknown',
      message: 'Name messages of the project by their ids.',
    });
  }
  if (errors.length > 0) {
    const message =
      errors.length === 1 ? errors[0]!.message : 'Some proposal fields are not valid.';
    throw new Validation('task_proposal_invalid', message, errors);
  }
  return {
    title: fields.title ?? '',
    description: fields.description ?? null,
    kind: input.kind ?? 'work',
    suggestedAssigneeId: suggested,
    dueDate: fields.dueDate ?? null,
    sourceMessageIds,
  };
}

/**
 * Why a proposal was rejected: one paragraph, cleaned; empty is none.
 *
 * @throws Validation `task_proposal_invalid` (`reason_too_long`)
 */
export function parseRejectReason(input: string | null | undefined): string | null {
  const reason = cleanText(input ?? '');
  if (textLength(reason) > MAX_REJECT_REASON_LENGTH) {
    const message = `A reason has at most ${String(MAX_REJECT_REASON_LENGTH)} characters.`;
    throw new Validation('task_proposal_invalid', message, [
      { path: 'reason', code: 'reason_too_long', message },
    ]);
  }
  return reason.length === 0 ? null : reason;
}

/**
 * A proposal is decided once.
 *
 * @throws InvalidState `task_proposal_decided`
 */
export function assertPending(proposal: Pick<TaskProposal, 'status'>): void {
  if (proposal.status !== 'pending') {
    throw new InvalidState(
      'task_proposal_decided',
      `This proposal was ${proposal.status} already: each is decided once.`,
      { details: { status: proposal.status } },
    );
  }
}

export interface Decision {
  readonly by: string;
  readonly at: Date;
}

export function accepted(
  proposal: TaskProposal,
  taskId: string,
  { by, at }: Decision,
): TaskProposal {
  assertPending(proposal);
  return {
    ...proposal,
    status: 'accepted',
    decidedBy: by,
    decidedAt: at,
    taskId,
    version: proposal.version + 1,
  };
}

export function rejected(
  proposal: TaskProposal,
  reason: string | null,
  { by, at }: Decision,
): TaskProposal {
  assertPending(proposal);
  return {
    ...proposal,
    status: 'rejected',
    decidedBy: by,
    decidedAt: at,
    rejectReason: reason,
    version: proposal.version + 1,
  };
}

/**
 * How titles are compared to warn of a task the project has already: cleaned titles, regardless
 * of case. Postgres compares `lower(title)` the same way.
 */
export function titleKey(title: string): string {
  return title.toLowerCase();
}
