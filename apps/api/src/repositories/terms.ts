import { Conflict } from '../domain/errors.js';
import type { ClosedStatus, TermsProposal } from '../domain/terms.js';

export interface ProposalsQuery {
  /** Only versions below this one (lists run newest first). */
  readonly before: number | null;
  readonly limit: number;
}

/** Terms proposals with their deliverables, split and acceptances (#16). */
export interface TermsRepository {
  /**
   * Stores a new proposal with its deliverables, split and acceptances. Only inside `uow.run`.
   *
   * @throws Conflict `proposal_open` when the project already has an open proposal, or
   *   `proposal_version_taken` when the version exists
   */
  insert(proposal: TermsProposal): Promise<void>;
  get(projectId: string, version: number): Promise<TermsProposal | null>;
  getOpen(projectId: string): Promise<TermsProposal | null>;
  /** The project's highest version; 0 before its first proposal. */
  latestVersion(projectId: string): Promise<number>;
  /** Closes the proposal with this status. @throws NotFound */
  close(id: string, status: ClosedStatus, at: Date): Promise<void>;
  /** Records a member's acceptance; false when they had already accepted. */
  addAcceptance(id: string, userId: string, at: Date): Promise<boolean>;
  /** Newest first, up to `limit + 1`. */
  list(projectId: string, query: ProposalsQuery): Promise<TermsProposal[]>;
}

export function proposalOpen(): Conflict {
  return new Conflict('proposal_open', 'The project already has an open proposal.');
}

export function proposalVersionTaken(): Conflict {
  return new Conflict('proposal_version_taken', 'That version of the terms already exists.');
}

export function proposalNotFoundMessage(): string {
  return 'Proposal not found.';
}
