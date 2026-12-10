import { Conflict, type FieldError, Forbidden, InvalidState, Validation } from './errors.js';
import type { ReviewPolicy, Revision, Submission } from './submissions.js';
import type { Deliverable } from './terms.js';
import { cleanText, textLength } from './text.js';
import { nextVersion } from './versioning.js';

/**
 * Reviews (#34): the project's owners look at a delivery and approve it, or ask for changes, by
 * hand in the web app. No agent reviews. An approval counts for the revision it names, so a new
 * revision starts the approvals again. Once enough owners approve the latest revision, as the
 * project's review policy asks, the submission is approved, its task is done, and its part of the
 * agreement counts as delivered, which is what earns its share (#40).
 */

export const REVIEW_DECISIONS = ['approve', 'request_changes'] as const;
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];

export const MAX_REVIEW_COMMENT_LENGTH = 4_000;

/** An owner's review of one revision of a submission, kept as it was given. */
export interface Review {
  readonly id: string;
  readonly submissionId: string;
  /** The revision it is about: the latest, when it was given. */
  readonly revision: number;
  readonly reviewerId: string;
  readonly decision: ReviewDecision;
  /** Markdown, or null. Asking for changes always says which. */
  readonly comment: string | null;
  /** Its submitter's own approval, as the project's only owner, which the policy allowed. */
  readonly selfApproval: boolean;
  readonly createdAt: Date;
}

/** What an owner says of a revision. */
export interface ReviewInput {
  readonly revision: number;
  readonly decision: ReviewDecision;
  readonly comment?: string | null;
}

/** A review whose words are checked. */
export interface ReviewRequest {
  readonly revision: number;
  readonly decision: ReviewDecision;
  readonly comment: string | null;
}

/**
 * Checks a review's words: the revision it names, its decision, and its comment, which asking for
 * changes needs.
 *
 * @throws Validation `review_invalid`, naming each field with its code: `revision_invalid`,
 *   `decision_invalid`, `comment_too_long` or `comment_required`
 */
export function parseReview(input: ReviewInput): ReviewRequest {
  const errors: FieldError[] = [];
  if (!Number.isSafeInteger(input.revision) || input.revision < 1) {
    errors.push({
      path: 'revision',
      code: 'revision_invalid',
      message: 'Name the revision you reviewed, from 1.',
    });
  }
  if (!(REVIEW_DECISIONS as readonly string[]).includes(input.decision)) {
    errors.push({
      path: 'decision',
      code: 'decision_invalid',
      message: 'Approve the work, or ask for changes.',
    });
  }
  const written =
    input.comment === undefined || input.comment === null ? '' : cleanText(input.comment);
  if (textLength(written) > MAX_REVIEW_COMMENT_LENGTH) {
    errors.push({
      path: 'comment',
      code: 'comment_too_long',
      message: `A comment has at most ${MAX_REVIEW_COMMENT_LENGTH} characters.`,
    });
  } else if (written === '' && input.decision === 'request_changes') {
    errors.push({
      path: 'comment',
      code: 'comment_required',
      message: 'Say what to change.',
    });
  }
  if (errors.length > 0) {
    throw new Validation('review_invalid', errors[0]!.message, errors);
  }
  return {
    revision: input.revision,
    decision: input.decision,
    comment: written === '' ? null : written,
  };
}

/**
 * Who approves a submission now, and how many of their approvals approve it, under the project's
 * review policy.
 */
export interface ApprovalRule {
  /** The owners whose approvals count. Empty while nobody can approve it. */
  readonly approverIds: readonly string[];
  /** How many of their approvals of the latest revision approve it. */
  readonly required: number;
  /** Whether its approver is its submitter, as the project's only owner. */
  readonly selfApproval: boolean;
}

/**
 * The rule for a submission: the owners other than its submitter approve it, as many as the
 * policy asks, or all of them when there are fewer. A submitter who is the project's only owner
 * approves their own, when the policy lets them, and nobody can while it doesn't.
 *
 * @param ownerIds the project's owners now
 */
export function approvalRule(
  policy: Pick<ReviewPolicy, 'requiredOwnerApprovals' | 'allowSoleOwnerSelfApproval'>,
  ownerIds: readonly string[],
  submitterId: string,
): ApprovalRule {
  const others = ownerIds.filter((id) => id !== submitterId);
  if (others.length > 0) {
    return {
      approverIds: others,
      required: Math.min(policy.requiredOwnerApprovals, others.length),
      selfApproval: false,
    };
  }
  const self = ownerIds.includes(submitterId) && policy.allowSoleOwnerSelfApproval;
  return { approverIds: self ? [submitterId] : [], required: 1, selfApproval: self };
}

/**
 * Who approved the revision, among those whose approvals count now: each once, in the order they
 * approved. An approval of an earlier revision, or by someone no longer an owner, counts for
 * nothing.
 */
export function approvalsOf(
  rule: ApprovalRule,
  reviews: readonly Review[],
  revision: number,
): string[] {
  const approvers = new Set(rule.approverIds);
  const counted: string[] = [];
  for (const review of [...reviews].sort(oldestFirst)) {
    if (
      review.revision === revision &&
      review.decision === 'approve' &&
      approvers.has(review.reviewerId) &&
      !counted.includes(review.reviewerId)
    ) {
      counted.push(review.reviewerId);
    }
  }
  return counted;
}

/** Whether these approvals of the latest revision approve the submission. */
export function isApproved(rule: ApprovalRule, approvals: readonly string[]): boolean {
  return rule.approverIds.length > 0 && approvals.length >= rule.required;
}

/**
 * Checks an owner's review of a submission: of its latest revision, while that is under review,
 * by someone who may review it. Asking for changes ends a revision's review, so the next review
 * is of the revision that makes them.
 *
 * @throws InvalidState `submission_closed` once approved or withdrawn; `changes_requested` while
 *   its submitter makes the changes asked for
 * @throws Conflict `stale_revision` for any revision but its latest, with that in
 *   `details.currentRevision`; `already_approved` for a second approval of a revision
 * @throws Forbidden `own_submission` for its submitter, unless they approve it as the project's
 *   only owner; `self_approval_off` for that owner while the policy doesn't let them
 */
export function assertReviewable(
  submission: Pick<Submission, 'status' | 'currentRevision' | 'submittedBy'>,
  request: Pick<ReviewRequest, 'revision' | 'decision'>,
  reviewerId: string,
  rule: ApprovalRule,
  reviews: readonly Review[],
): void {
  if (submission.status === 'approved') {
    throw new InvalidState('submission_closed', 'This work was approved already.');
  }
  if (submission.status === 'withdrawn') {
    throw new InvalidState(
      'submission_closed',
      'This work was withdrawn: there is nothing to review.',
    );
  }
  if (request.revision !== submission.currentRevision) {
    throw new Conflict(
      'stale_revision',
      `Revision ${submission.currentRevision} is the latest: review that one.`,
      { details: { currentRevision: submission.currentRevision } },
    );
  }
  if (submission.status === 'changes_requested') {
    throw new InvalidState(
      'changes_requested',
      'Changes were asked for: review the revision that makes them.',
    );
  }
  if (reviewerId === submission.submittedBy) {
    if (rule.approverIds.length === 0) {
      throw new Forbidden(
        'self_approval_off',
        "The review policy doesn't let a project's only owner approve their own work: make " +
          'someone else an owner to approve it, or change the policy.',
      );
    }
    if (!rule.selfApproval || request.decision !== 'approve') {
      throw new Forbidden(
        'own_submission',
        rule.selfApproval
          ? 'You handed this in: hand in a new revision with your changes instead.'
          : 'You handed this in, so another owner reviews it.',
      );
    }
  }
  const approvedBefore = reviews.some(
    (review) =>
      review.revision === request.revision &&
      review.decision === 'approve' &&
      review.reviewerId === reviewerId,
  );
  if (request.decision === 'approve' && approvedBefore) throw alreadyApproved();
}

export function alreadyApproved(): Conflict {
  return new Conflict('already_approved', 'You approved this revision already.');
}

/** A new review of the submission's latest revision. */
export function newReview(
  id: string,
  submission: Pick<Submission, 'id' | 'submittedBy'>,
  request: ReviewRequest,
  reviewerId: string,
  at: Date,
): Review {
  return {
    id,
    submissionId: submission.id,
    revision: request.revision,
    reviewerId,
    decision: request.decision,
    comment: request.comment,
    selfApproval: request.decision === 'approve' && reviewerId === submission.submittedBy,
    createdAt: at,
  };
}

/** The submission approved at `at`: closed, its part delivered. */
export function approvedSubmission(submission: Submission, at: Date): Submission {
  return {
    ...submission,
    status: 'approved',
    updatedAt: at,
    version: nextVersion(submission.version),
  };
}

/** The submission sent back at `at`: its submitter hands in the changes as a new revision. */
export function changesRequestedSubmission(submission: Submission, at: Date): Submission {
  return {
    ...submission,
    status: 'changes_requested',
    updatedAt: at,
    version: nextVersion(submission.version),
  };
}

/** An approved submission, with the revision that was approved: its last. */
export interface ApprovedDelivery {
  readonly submission: Submission;
  readonly revision: Revision;
}

/** How far one agreed deliverable is. */
export interface DeliverableProgress {
  readonly deliverable: Deliverable;
  /** The pieces approved towards its quantity: each link and file of an approved revision. */
  readonly delivered: number;
  readonly complete: boolean;
  /** The approved work that counts towards it, oldest first, whoever handed it in. */
  readonly approved: readonly ApprovedDelivery[];
}

/** A member's agreed deliverables, in the agreement's order. */
export interface MemberProgress {
  readonly userId: string;
  readonly deliverables: readonly DeliverableProgress[];
  /** Whether every one of them is delivered. */
  readonly complete: boolean;
}

/** The pieces a revision delivers: each of its links and files. */
export function piecesOf(revision: Pick<Revision, 'links' | 'assetIds'>): number {
  return revision.links.length + revision.assetIds.length;
}

/**
 * Each member's agreed deliverables, members in the agreement's order, with the approved work
 * that counts towards each: only approved work, whoever handed it in, so a part someone else
 * finished shows who did (#40). Work for a deliverable the agreement no longer has counts for
 * nothing.
 */
export function deliverableProgress(
  deliverables: readonly Deliverable[],
  approved: readonly ApprovedDelivery[],
): MemberProgress[] {
  const byMember = new Map<string, DeliverableProgress[]>();
  for (const deliverable of deliverables) {
    const counted = approved.filter(
      ({ submission }) => submission.deliverableKey === deliverable.key,
    );
    const delivered = counted.reduce((sum, { revision }) => sum + piecesOf(revision), 0);
    byMember.set(deliverable.userId, [
      ...(byMember.get(deliverable.userId) ?? []),
      { deliverable, delivered, complete: delivered >= deliverable.quantity, approved: counted },
    ]);
  }
  return [...byMember].map(([userId, parts]) => ({
    userId,
    deliverables: parts,
    complete: parts.every(({ complete }) => complete),
  }));
}

function oldestFirst(a: Review, b: Review): number {
  return a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
