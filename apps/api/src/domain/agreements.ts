import { InvalidState } from './errors.js';
import type { Acceptance, Terms, TermsProposal } from './terms.js';

/**
 * An agreement (#17): terms every member accepted, frozen. Version 1 is the first; each accepted
 * amendment is the next. It never changes: work and money follow the version in force when they
 * happen. Members who joined after it have no share until an amendment names them, and members who
 * left keep theirs until an amendment drops them.
 */
export interface Agreement extends Terms {
  readonly id: string;
  readonly projectId: string;
  readonly version: number;
  /** The accepted proposal it was made from. */
  readonly proposalId: string;
  readonly proposalVersion: number;
  /** When it took effect: when its last member accepted. Never before the previous version's. */
  readonly effectiveFrom: Date;
  /** Every member in its split, and when each accepted. */
  readonly acceptedBy: readonly Acceptance[];
}

/**
 * The agreement an accepted proposal makes: the project's next version, effective from `at`. If
 * the clock reads earlier than the previous version's start, the new one starts with it instead,
 * so versions always take effect in order.
 *
 * @throws InvalidState `proposal_<status>` for a proposal that is not accepted
 */
export function agreementFrom(
  proposal: TermsProposal,
  previous: Agreement | null,
  id: string,
  at: Date,
): Agreement {
  if (proposal.status !== 'accepted') {
    throw new InvalidState(
      `proposal_${proposal.status}`,
      'Only terms every member accepted make an agreement.',
      { details: { status: proposal.status, version: proposal.version } },
    );
  }
  const effectiveFrom =
    previous !== null && previous.effectiveFrom.getTime() > at.getTime()
      ? previous.effectiveFrom
      : at;
  return {
    id,
    projectId: proposal.projectId,
    version: (previous?.version ?? 0) + 1,
    proposalId: proposal.id,
    proposalVersion: proposal.version,
    effectiveFrom,
    startDate: proposal.startDate,
    endDate: proposal.endDate,
    releaseDate: proposal.releaseDate,
    notes: proposal.notes,
    deliverables: proposal.deliverables.map((item) => ({ ...item })),
    split: proposal.split.map((line) => ({ ...line })),
    currency: proposal.currency,
    sources: proposal.sources.map((source) => ({ ...source })),
    costsRepaidFirst: proposal.costsRepaidFirst,
    conceptOwnerId: proposal.conceptOwnerId,
    leaverRule: proposal.leaverRule,
    acceptedBy: proposal.acceptances.map((acceptance) => ({ ...acceptance })),
  };
}

/**
 * The agreement in force at `time`: the latest version that had taken effect by then, or null
 * before the first. Sales follow it (#39), so an amendment never reaches back.
 */
export function inForceAt(agreements: readonly Agreement[], time: Date): Agreement | null {
  let found: Agreement | null = null;
  for (const agreement of agreements) {
    if (agreement.effectiveFrom.getTime() > time.getTime()) continue;
    if (found === null || agreement.version > found.version) found = agreement;
  }
  return found;
}
