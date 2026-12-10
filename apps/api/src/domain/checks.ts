import { Conflict, InvalidState } from './errors.js';
import { type ApprovedDelivery, piecesOf } from './reviews.js';
import type { Revision, Submission } from './submissions.js';
import type { Task } from './tasks.js';
import type { Deliverable } from './terms.js';
import { localTime } from './timezones.js';

/**
 * Checks on a delivery (#35). Before the owners look, Troupe's own rules catch the obvious misses,
 * and a teammate's Claude Code can leave notes. Rules and agents give findings; only people
 * approve. A blocking finding from the rules holds approval until the submitter escalates the
 * work to the owners. Agents' findings never hold anything.
 *
 * The rules read the delivery as things stand, against the agreement in force, so their findings
 * are worked out whenever they are needed and never stored: a new revision, or an amendment that
 * drops or adds a deliverable, shows at once.
 */

export const FINDING_SOURCES = ['rules', 'agent'] as const;
export type FindingSource = (typeof FINDING_SOURCES)[number];

export const FINDING_SEVERITIES = ['blocking', 'warning', 'info'] as const;
export type FindingSeverity = (typeof FINDING_SEVERITIES)[number];

/** Something a check found in a delivery. */
export interface Finding {
  readonly source: FindingSource;
  /** Only a blocking finding from the rules holds approval. */
  readonly severity: FindingSeverity;
  /** Lowercase words joined by underscores, as `deliverable_not_agreed`. */
  readonly code: string;
  readonly message: string;
  /** What in the delivery it is about, as `links.0`; null for all of it. */
  readonly target: string | null;
}

/** What the rules look at: a submission's latest revision, under the agreement in force. */
export interface CheckSubject {
  readonly submission: Pick<Submission, 'id' | 'deliverableKey' | 'createdAt'>;
  readonly revision: Pick<Revision, 'links' | 'assetIds'>;
  readonly task: Pick<Task, 'dueDate'>;
  /** The deliverables of the agreement in force; null before the team agrees any. */
  readonly deliverables: readonly Deliverable[] | null;
  /** The project's approved work, which already counts towards its deliverables. */
  readonly approved: readonly ApprovedDelivery[];
  /** The project's time zone: due dates are its dates. */
  readonly timezone: string;
}

/**
 * What Troupe's rules find in a submission's latest revision:
 *
 * - `deliverable_not_agreed` (blocking): it counts for a deliverable the agreement in force
 *   doesn't have, so approving it would count it for nothing.
 * - `incomplete` (warning) or `more_than_asked` (info): its links and files, with the approved
 *   work that already counts, fall short of what its deliverable asks for, or go past it.
 * - `past_task_due_date` and `past_deliverable_due_date` (warnings): it was first handed in after
 *   the date, in the project's time zone.
 * - `link_unchecked` (info), for each link: Troupe never opens links, so a person checks them.
 */
export function ruleFindings(subject: CheckSubject): Finding[] {
  const { submission, revision, task, deliverables, approved, timezone } = subject;
  const findings: Finding[] = [];
  const key = submission.deliverableKey;
  const deliverable =
    key === null ? null : (deliverables?.find((agreed) => agreed.key === key) ?? null);

  if (key !== null && deliverable === null) {
    findings.push(
      rule(
        'blocking',
        'deliverable_not_agreed',
        "It counts for a deliverable the agreement in force doesn't have. Link its task to one " +
          "of the agreement's deliverables and hand in a new revision, or its submitter can " +
          'escalate it to the owners.',
      ),
    );
  }
  if (deliverable !== null) {
    const before = approved
      .filter(
        (counted) =>
          counted.submission.id !== submission.id &&
          counted.submission.deliverableKey === deliverable.key,
      )
      .reduce((sum, counted) => sum + piecesOf(counted.revision), 0);
    const delivered = before + piecesOf(revision);
    if (delivered < deliverable.quantity) {
      findings.push(
        rule(
          'warning',
          'incomplete',
          `This brings its deliverable to ${String(delivered)} of the ` +
            `${String(deliverable.quantity)} pieces it asks for.`,
        ),
      );
    } else if (delivered > deliverable.quantity) {
      findings.push(
        rule(
          'info',
          'more_than_asked',
          `This brings its deliverable to ${String(delivered)} pieces: it asks for ` +
            `${String(deliverable.quantity)}.`,
        ),
      );
    }
  }

  const handedIn = localTime(submission.createdAt, timezone).day;
  if (task.dueDate !== null && handedIn > task.dueDate) {
    findings.push(
      rule(
        'warning',
        'past_task_due_date',
        `First handed in on ${handedIn}, after the task's due date, ${task.dueDate}.`,
      ),
    );
  }
  if (deliverable !== null && deliverable.dueDate !== null && handedIn > deliverable.dueDate) {
    findings.push(
      rule(
        'warning',
        'past_deliverable_due_date',
        `First handed in on ${handedIn}, after its deliverable's due date, ${deliverable.dueDate}.`,
      ),
    );
  }

  revision.links.forEach((_link, index) => {
    findings.push(
      rule(
        'info',
        'link_unchecked',
        'Troupe never opens links: check this one yourself.',
        `links.${String(index)}`,
      ),
    );
  });
  return findings;
}

function rule(
  severity: FindingSeverity,
  code: string,
  message: string,
  target: string | null = null,
): Finding {
  return { source: 'rules', severity, code, message, target };
}

/** The codes of the rules' blocking findings, each once: what holds approval. */
export function blockingCodes(findings: readonly Finding[]): string[] {
  return [
    ...new Set(
      findings
        .filter(({ source, severity }) => source === 'rules' && severity === 'blocking')
        .map(({ code }) => code),
    ),
  ];
}

/**
 * A submitter's ask that the owners decide on a revision despite what the rules found in it. It
 * holds for that revision only: the next one is checked afresh.
 */
export interface Escalation {
  readonly submissionId: string;
  readonly revision: number;
  readonly escalatedBy: string;
  /** The blocking findings it overrides, by code. */
  readonly codes: readonly string[];
  readonly createdAt: Date;
}

/**
 * Checks that approval may finish the latest revision's review: the rules found nothing blocking
 * in it, or its submitter escalated it. Asking for changes is never held.
 *
 * @throws InvalidState `blocking_findings`, with the codes in `details.codes`
 */
export function assertUnblocked(codes: readonly string[], escalated: boolean): void {
  if (codes.length > 0 && !escalated) {
    throw new InvalidState(
      'blocking_findings',
      'The checks found a problem that holds approval. Ask for changes, or approve it once its ' +
        'submitter escalates it to the owners.',
      { details: { codes } },
    );
  }
}

/**
 * Checks a submitter's escalation of the latest revision: while it is under review, with
 * something blocking to escalate, once.
 *
 * @throws InvalidState `submission_closed` once approved or withdrawn; `changes_requested` while
 *   the changes asked for are made; `nothing_to_escalate` when the rules found nothing blocking
 * @throws Conflict `already_escalated` for the same revision again
 */
export function assertEscalatable(
  submission: Pick<Submission, 'status'>,
  codes: readonly string[],
  escalated: boolean,
): void {
  if (submission.status === 'approved' || submission.status === 'withdrawn') {
    throw new InvalidState('submission_closed', `This work was ${submission.status} already.`);
  }
  if (submission.status === 'changes_requested') {
    throw new InvalidState(
      'changes_requested',
      'Changes were asked for: hand in a new revision with them instead.',
    );
  }
  if (escalated) throw alreadyEscalated();
  if (codes.length === 0) {
    throw new InvalidState(
      'nothing_to_escalate',
      'The checks found nothing that holds approval: the owners can approve it as it is.',
    );
  }
}

export function alreadyEscalated(): Conflict {
  return new Conflict('already_escalated', 'You escalated this revision already.');
}

/** The submitter's escalation of the submission's latest revision, overriding `codes`. */
export function newEscalation(
  submission: Pick<Submission, 'id' | 'currentRevision' | 'submittedBy'>,
  codes: readonly string[],
  at: Date,
): Escalation {
  return {
    submissionId: submission.id,
    revision: submission.currentRevision,
    escalatedBy: submission.submittedBy,
    codes,
    createdAt: at,
  };
}
