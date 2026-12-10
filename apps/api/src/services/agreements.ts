import { type Agreement, agreementFrom } from '../domain/agreements.js';
import { NotFound } from '../domain/errors.js';
import type { EventActor } from '../domain/events.js';
import { promotedBy } from '../domain/memberships.js';
import {
  type CursorValue,
  invalidCursor,
  type Page,
  pageRequest,
  toPage,
} from '../domain/pagination.js';
import type { TermsProposal } from '../domain/terms.js';
import type { Actor } from '../domain/users.js';
import type { IdGenerator } from '../ports/ids.js';
import type { AgreementRepository } from '../repositories/agreements.js';
import type { MembershipRepository } from '../repositories/projects.js';
import type { Authz } from './authz.js';
import type { CancelRequestLapser } from './cancel-request-lapser.js';
import type { CostLapser } from './cost-lapser.js';
import type { EventRecorder } from './events.js';
import type { ApprovalSettler } from './submissions.js';

export interface AgreementRecorderDeps {
  readonly agreements: AgreementRepository;
  readonly memberships: MembershipRepository;
  readonly events: EventRecorder;
  readonly ids: IdGenerator;
  /** Work the checks held for a deliverable the old agreement lacked may now be approved (#35). */
  readonly approvals: ApprovalSettler;
  /** A request to cancel the project asked the team before the new members joined it (#99). */
  readonly cancelRequests: Pick<CancelRequestLapser, 'lapseOpen'>;
  /** So did the shared costs not yet released (#42): the new members pay no share of them. */
  readonly costs: Pick<CostLapser, 'lapse'>;
}

/**
 * Freezes accepted terms into the project's next agreement (#17). The terms service calls it in
 * the unit that accepts them, under the project's lock, so versions are numbered one at a time
 * and accepted terms always have their agreement. In the same unit (ADR 0012), every joining
 * member the agreement names becomes a member (#94): from then on they see the plan and the work,
 * and an open request to cancel the project, which asked the team without them, lapses (#99), as
 * does every shared cost not yet released (#42).
 * Then work open for review whose approvals were given, and which the checks held only for a
 * deliverable the agreement now has, is approved (#35).
 */
export class AgreementRecorder {
  readonly #deps: AgreementRecorderDeps;

  constructor(deps: AgreementRecorderDeps) {
    this.#deps = deps;
  }

  async record(proposal: TermsProposal, actor: EventActor, at: Date): Promise<Agreement> {
    const { agreements, memberships, events, ids, approvals, cancelRequests, costs } = this.#deps;
    const previous = await agreements.current(proposal.projectId);
    const agreement = agreementFrom(proposal, previous, ids.next(), at);
    await agreements.insert(agreement);
    await events.record({
      type: 'agreement.created',
      projectId: agreement.projectId,
      actor,
      audience: { kind: 'everyone' },
      payload: {
        agreementId: agreement.id,
        version: agreement.version,
        proposalVersion: agreement.proposalVersion,
        effectiveFrom: agreement.effectiveFrom.toISOString(),
      },
    });
    const named = new Set(agreement.split.map(({ userId }) => userId));
    const current = (await memberships.list(agreement.projectId)).map(
      ({ membership }) => membership,
    );
    const promotions = promotedBy(current, named);
    for (const promoted of promotions) {
      await memberships.update(promoted);
      await events.record({
        type: 'member.joined',
        projectId: agreement.projectId,
        actor,
        audience: { kind: 'everyone' },
        payload: {
          membershipId: promoted.id,
          userId: promoted.userId,
          agreementId: agreement.id,
        },
      });
    }
    if (promotions.length > 0) {
      await cancelRequests.lapseOpen(agreement.projectId, actor, 'member_joined');
      await costs.lapse(agreement.projectId, actor, 'member_joined');
    }
    await approvals.settle(agreement.projectId, actor);
    return agreement;
  }
}

export interface AgreementsInput {
  readonly limit?: number;
  readonly cursor?: string | null;
}

export interface AgreementServiceDeps {
  readonly agreements: AgreementRepository;
  readonly authz: Authz;
}

function agreementNotFound(message: string): NotFound {
  return new NotFound('agreement_not_found', message);
}

function versionCursor(values: readonly CursorValue[]): number {
  const [version] = values;
  if (values.length !== 1 || typeof version !== 'number' || !Number.isInteger(version)) {
    throw invalidCursor();
  }
  return version;
}

/** A project's agreements, for its members (#17). Agents may read them too. */
export class AgreementService {
  readonly #deps: AgreementServiceDeps;

  constructor(deps: AgreementServiceDeps) {
    this.#deps = deps;
  }

  /** Newest version first. */
  async list(
    actor: Actor,
    projectId: string,
    input: AgreementsInput = {},
  ): Promise<Page<Agreement>> {
    await this.#deps.authz.require(actor, projectId, 'project.read');
    const page = pageRequest(input);
    const rows = await this.#deps.agreements.list(projectId, {
      before: page.after === null ? null : versionCursor(page.after),
      limit: page.limit,
    });
    return toPage(rows, page.limit, ({ version }) => [version]);
  }

  /** The latest version. @throws NotFound `agreement_not_found` before the first */
  async current(actor: Actor, projectId: string): Promise<Agreement> {
    await this.#deps.authz.require(actor, projectId, 'project.read');
    const agreement = await this.#deps.agreements.current(projectId);
    if (agreement === null) {
      throw agreementNotFound('The members have not agreed on terms yet.');
    }
    return agreement;
  }

  /** @throws NotFound `agreement_not_found` */
  async get(actor: Actor, projectId: string, version: number): Promise<Agreement> {
    await this.#deps.authz.require(actor, projectId, 'project.read');
    const agreement = await this.#deps.agreements.get(projectId, version);
    if (agreement === null) throw agreementNotFound('Agreement not found.');
    return agreement;
  }

  /**
   * The version in force at `time`: the latest one that had taken effect by then. Revenue (#39)
   * splits each sale by it.
   *
   * @throws NotFound `agreement_not_found` before the first took effect
   */
  async at(actor: Actor, projectId: string, time: Date): Promise<Agreement> {
    await this.#deps.authz.require(actor, projectId, 'project.read');
    const agreement = await this.#deps.agreements.at(projectId, time);
    if (agreement === null) throw agreementNotFound('No agreement was in force then.');
    return agreement;
  }
}
