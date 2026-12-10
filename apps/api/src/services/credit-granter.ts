import {
  type Credit,
  type CreditCandidate,
  creditReleasedOn,
  creditRoleTitle,
  earnsCredit,
  newCredit,
} from '../domain/credits.js';
import type { EventActor } from '../domain/events.js';
import type { Membership, Project } from '../domain/projects.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { AgreementRepository } from '../repositories/agreements.js';
import type { CreditRepository } from '../repositories/credits.js';
import type { MembershipRepository } from '../repositories/projects.js';
import type { RoleRepository } from '../repositories/roles.js';
import type { SubmissionRepository } from '../repositories/submissions.js';
import type { UserRepository } from '../repositories/users.js';
import type { EventRecorder } from './events.js';

export interface CreditGranterDeps {
  readonly credits: CreditRepository;
  readonly memberships: MembershipRepository;
  readonly users: UserRepository;
  /** The open roles (#91) members were picked for, by the titles they have. */
  readonly roles: RoleRepository;
  /** Approved parts (#34): who left after one still gets a credit. */
  readonly submissions: SubmissionRepository;
  /** The release date the terms agreed (#95). */
  readonly agreements: AgreementRepository;
  readonly events: EventRecorder;
  readonly ids: IdGenerator;
  readonly clock: Clock;
}

type Candidate = CreditCandidate & { readonly membership: Membership };

/**
 * Credits everyone who made a project once it is done (#101): owners and members still in it, and
 * whoever left after one of their parts was approved. The lifecycle calls it in the completing
 * unit, under the project's lock, so it sees the members, roles and agreement as they were when
 * the project ended. A person keeps the credit they have, so each is made once.
 */
export class CreditGranter {
  readonly #deps: CreditGranterDeps;

  constructor(deps: CreditGranterDeps) {
    this.#deps = deps;
  }

  /** @returns the credits it made, each announced to its member (`credit.created`) */
  async grant(project: Project, actor: EventActor): Promise<Credit[]> {
    const { credits, roles, agreements, events, ids, clock } = this.#deps;
    const now = clock.now();
    const { candidates, approved } = await this.#candidates(project.id);
    const roleTitles = new Map((await roles.list(project.id)).map(({ id, title }) => [id, title]));
    const releasedOn = creditReleasedOn(
      await agreements.current(project.id),
      project.completedAt ?? now,
      project.timezone,
    );
    const made: Credit[] = [];
    for (const candidate of candidates) {
      if (!earnsCredit(candidate)) continue;
      const { membership } = candidate;
      const credit = newCredit(
        {
          id: ids.next(),
          userId: membership.userId,
          projectId: project.id,
          projectTitle: project.title,
          roleTitle: creditRoleTitle(membership, roleTitles),
          releasedOn,
          refCode: membership.refCode,
        },
        now,
      );
      if (!(await credits.insert(credit))) continue;
      await events.record({
        type: 'credit.created',
        projectId: project.id,
        actor,
        audience: { kind: 'users', userIds: [credit.userId] },
        payload: {
          creditId: credit.id,
          userId: credit.userId,
          roleTitle: credit.roleTitle,
          releasedOn,
          approvedPart: approved.has(credit.userId),
        },
      });
      made.push(credit);
    }
    return made;
  }

  /**
   * Everyone still in the project, in the order they joined, then everyone who left after one of
   * their parts was approved.
   */
  async #candidates(
    projectId: string,
  ): Promise<{ candidates: Candidate[]; approved: ReadonlySet<string> }> {
    const { memberships, users, submissions } = this.#deps;
    const approved = new Set(
      (await submissions.approved(projectId)).map(({ submission }) => submission.submittedBy),
    );
    const current = await memberships.list(projectId);
    const candidates: Candidate[] = current.map(({ membership, user }) => ({
      membership,
      deleted: user.deletedAt !== null,
      approvedPart: approved.has(membership.userId),
    }));
    const inIt = new Set(current.map(({ membership }) => membership.userId));
    const leftIds = [...approved].filter((userId) => !inIt.has(userId));
    if (leftIds.length === 0) return { candidates, approved };
    const people = new Map((await users.getMany(leftIds)).map((user) => [user.id, user]));
    for (const userId of leftIds) {
      const membership = await memberships.getIncludingEnded(projectId, userId);
      if (membership === null) continue;
      const person = people.get(userId);
      candidates.push({
        membership,
        deleted: person === undefined || person.deletedAt !== null,
        approvedPart: true,
      });
    }
    return { candidates, approved };
  }
}
