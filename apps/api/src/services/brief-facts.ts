import { BRIEF_LIST_LIMIT, type BriefFacts, briefFacts } from '../domain/briefs.js';
import type { MembershipRepository } from '../repositories/projects.js';
import type { TaskProposalRepository } from '../repositories/task-proposals.js';
import type { TaskRepository } from '../repositories/tasks.js';
import type { TermsRepository } from '../repositories/terms.js';

export interface BriefFactsServiceDeps {
  readonly memberships: MembershipRepository;
  readonly tasks: TaskRepository;
  readonly proposals: TaskProposalRepository;
  readonly terms: TermsRepository;
}

/**
 * Gathers a brief's facts (#31) from a project's records: its board, the proposals and terms
 * waiting on someone, and the names of its members. It reads no chat, so nothing from anyone's
 * lane can reach a brief, and it asks no permission: its callers decide who sees the facts.
 */
export class BriefFactsService {
  readonly #deps: BriefFactsServiceDeps;

  constructor(deps: BriefFactsServiceDeps) {
    this.#deps = deps;
  }

  /**
   * The facts for the project's date `day`, counting work done after `since`.
   */
  async gather(projectId: string, day: string, since: Date): Promise<BriefFacts> {
    const { memberships, tasks, proposals, terms } = this.#deps;
    const [members, board, pending, pendingProposals, openTerms] = await Promise.all([
      memberships.list(projectId),
      tasks.listOpenAndDoneAfter(projectId, since),
      proposals.list(projectId, { status: 'pending', before: null, limit: BRIEF_LIST_LIMIT }),
      proposals.countPending(projectId),
      terms.getOpen(projectId),
    ]);
    return briefFacts({
      day,
      since,
      tasks: board,
      people: new Map(members.map(({ user }) => [user.id, user.displayName])),
      proposals: pending,
      pendingProposals,
      terms: openTerms,
      memberIds: members.map(({ user }) => user.id),
    });
  }
}
