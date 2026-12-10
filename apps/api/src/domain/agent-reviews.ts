import { type Finding, FINDING_SEVERITIES, type FindingSeverity } from './checks.js';
import { Conflict, type FieldError, Forbidden, InvalidState, Validation } from './errors.js';
import type { Submission } from './submissions.js';
import { cleanLine, cleanText, textLength } from './text.js';

/**
 * Teammates' Claude Code reviews (#35). The submitter or an owner asks for them; then any other
 * member's own Claude Code can look at the delivery on its own computer, such as by running
 * ffprobe on a file, and post its verdict with findings. It is advice: it never approves anything
 * and never holds an approval.
 */

export const AGENT_VERDICTS = ['pass', 'fail'] as const;
export type AgentVerdict = (typeof AGENT_VERDICTS)[number];

export const MAX_AGENT_FINDINGS = 20;
export const MAX_FINDING_MESSAGE_LENGTH = 1_000;
export const MAX_FINDING_TARGET_LENGTH = 100;

/** Lowercase words joined by underscores, at most 40 characters, as `audio_clipping`. */
const FINDING_CODE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
const MAX_FINDING_CODE_LENGTH = 40;

/** A request that teammates' Claude Code review a submission, open while it is under review. */
export interface AgentReviewRequest {
  readonly id: string;
  readonly submissionId: string;
  readonly requestedBy: string;
  readonly createdAt: Date;
}

/** A teammate's Claude Code review of one revision, kept as it was posted. */
export interface AgentReview {
  readonly id: string;
  readonly submissionId: string;
  readonly revision: number;
  /** The member whose Claude Code posted it. */
  readonly reviewerId: string;
  readonly verdict: AgentVerdict;
  /** Each from `agent`, in the order posted. */
  readonly findings: readonly Finding[];
  readonly createdAt: Date;
}

export interface AgentFindingInput {
  readonly severity: FindingSeverity;
  readonly code: string;
  readonly message: string;
  readonly target?: string | null;
}

/** What a Claude Code review says, as it is sent. */
export interface AgentReviewInput {
  readonly revision: number;
  readonly verdict: AgentVerdict;
  readonly findings?: readonly AgentFindingInput[];
}

/** A Claude Code review whose words are checked. */
export interface AgentReviewDraft {
  readonly revision: number;
  readonly verdict: AgentVerdict;
  readonly findings: readonly Finding[];
}

/**
 * Checks a Claude Code review: the revision it names, its verdict, and up to 20 findings, each
 * with a known severity, a code, a message and what it is about. A failing review says why.
 *
 * @throws Validation `agent_review_invalid`, naming each field with its code: `revision_invalid`,
 *   `verdict_invalid`, `findings_too_many`, `findings_required`, `severity_invalid`,
 *   `code_invalid`, `message_required`, `message_too_long` or `target_too_long`
 */
export function parseAgentReview(input: AgentReviewInput): AgentReviewDraft {
  const errors: FieldError[] = [];
  if (!Number.isSafeInteger(input.revision) || input.revision < 1) {
    errors.push({
      path: 'revision',
      code: 'revision_invalid',
      message: 'Name the revision you reviewed, from 1.',
    });
  }
  if (!(AGENT_VERDICTS as readonly string[]).includes(input.verdict)) {
    errors.push({ path: 'verdict', code: 'verdict_invalid', message: 'Say pass, or fail.' });
  }
  const given = input.findings ?? [];
  if (given.length > MAX_AGENT_FINDINGS) {
    errors.push({
      path: 'findings',
      code: 'findings_too_many',
      message: `A review has at most ${String(MAX_AGENT_FINDINGS)} findings.`,
    });
  } else if (given.length === 0 && input.verdict === 'fail') {
    errors.push({
      path: 'findings',
      code: 'findings_required',
      message: 'A failing review says why, in a finding at least.',
    });
  }
  const findings = given.slice(0, MAX_AGENT_FINDINGS).map((finding, index) => {
    const at = `findings.${String(index)}`;
    if (!(FINDING_SEVERITIES as readonly string[]).includes(finding.severity)) {
      errors.push({
        path: `${at}.severity`,
        code: 'severity_invalid',
        message: 'A finding is blocking, a warning, or info.',
      });
    }
    if (finding.code.length > MAX_FINDING_CODE_LENGTH || !FINDING_CODE.test(finding.code)) {
      errors.push({
        path: `${at}.code`,
        code: 'code_invalid',
        message:
          'A code is lowercase words joined by underscores, at most ' +
          `${String(MAX_FINDING_CODE_LENGTH)} characters, as audio_clipping.`,
      });
    }
    const message = cleanText(finding.message);
    if (message === '') {
      errors.push({
        path: `${at}.message`,
        code: 'message_required',
        message: 'Say what you found.',
      });
    } else if (textLength(message) > MAX_FINDING_MESSAGE_LENGTH) {
      errors.push({
        path: `${at}.message`,
        code: 'message_too_long',
        message: `A finding's message has at most ${String(MAX_FINDING_MESSAGE_LENGTH)} characters.`,
      });
    }
    const target =
      finding.target === undefined || finding.target === null ? '' : cleanLine(finding.target);
    if (textLength(target) > MAX_FINDING_TARGET_LENGTH) {
      errors.push({
        path: `${at}.target`,
        code: 'target_too_long',
        message: `What a finding is about takes at most ${String(MAX_FINDING_TARGET_LENGTH)} characters.`,
      });
    }
    return {
      source: 'agent' as const,
      severity: finding.severity,
      code: finding.code,
      message,
      target: target === '' ? null : target,
    };
  });
  if (errors.length > 0) {
    throw new Validation('agent_review_invalid', errors[0]!.message, errors);
  }
  return { revision: input.revision, verdict: input.verdict, findings };
}

/**
 * Checks a member's Claude Code review of a submission: of its latest revision while it is under
 * review, asked for, by someone other than its submitter, once per revision.
 *
 * @throws InvalidState `submission_closed` once approved or withdrawn; `changes_requested` while
 *   the changes asked for are made; `review_not_requested` until its submitter or an owner asks
 *   for reviews
 * @throws Conflict `stale_revision` for any revision but its latest, with that in
 *   `details.currentRevision`; `already_reviewed` for the reviewer's second review of a revision
 * @throws Forbidden `own_submission` for its submitter's own Claude Code
 */
export function assertAgentReviewable(
  submission: Pick<Submission, 'status' | 'currentRevision' | 'submittedBy'>,
  draft: Pick<AgentReviewDraft, 'revision'>,
  reviewerId: string,
  request: AgentReviewRequest | null,
  reviews: readonly AgentReview[],
): void {
  if (submission.status === 'approved' || submission.status === 'withdrawn') {
    throw new InvalidState(
      'submission_closed',
      `This work was ${submission.status} already: there is nothing to review.`,
    );
  }
  if (draft.revision !== submission.currentRevision) {
    throw new Conflict(
      'stale_revision',
      `Revision ${String(submission.currentRevision)} is the latest: review that one.`,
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
    throw new Forbidden(
      'own_submission',
      "Your teammates' Claude Code reviews work you handed in, not your own.",
    );
  }
  if (request === null) {
    throw new InvalidState(
      'review_not_requested',
      'Nobody asked for Claude Code reviews of this work. Its submitter or an owner asks for ' +
        'them in Troupe.',
    );
  }
  if (
    reviews.some(({ revision, reviewerId: by }) => revision === draft.revision && by === reviewerId)
  ) {
    throw alreadyReviewed();
  }
}

export function alreadyRequested(): Conflict {
  return new Conflict('already_requested', 'Reviews of this work were asked for already.');
}

export function alreadyReviewed(): Conflict {
  return new Conflict('already_reviewed', 'You reviewed this revision already.');
}

/** A new Claude Code review of the submission's latest revision. */
export function newAgentReview(
  id: string,
  submission: Pick<Submission, 'id'>,
  draft: AgentReviewDraft,
  reviewerId: string,
  at: Date,
): AgentReview {
  return {
    id,
    submissionId: submission.id,
    revision: draft.revision,
    reviewerId,
    verdict: draft.verdict,
    findings: draft.findings,
    createdAt: at,
  };
}

/**
 * Checks that a review request may be made: while the work is under review, or its changes are
 * being made.
 *
 * @throws InvalidState `submission_closed` once approved or withdrawn
 */
export function assertRequestable(submission: Pick<Submission, 'status'>): void {
  if (submission.status === 'approved' || submission.status === 'withdrawn') {
    throw new InvalidState(
      'submission_closed',
      `This work was ${submission.status} already: there is nothing to review.`,
    );
  }
}
