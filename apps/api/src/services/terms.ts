import { Conflict, NotFound, Validation } from '../domain/errors.js';
import {
  invalidCursor,
  type CursorValue,
  type Page,
  pageRequest,
  toPage,
} from '../domain/pagination.js';
import {
  assertOpen,
  awaitingAcceptance,
  coversMembers,
  diffTerms,
  parseTerms,
  startingTerms,
  type Terms,
  type TermsDiff,
  type TermsInput,
  type TermsProposal,
} from '../domain/terms.js';
import { campaignLock } from '../domain/campaigns.js';
import type { EventActor } from '../domain/events.js';
import { salesLock } from '../domain/offers.js';
import type { Actor } from '../domain/users.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { Logger } from '../ports/logger.js';
import type { CampaignRepository } from '../repositories/campaigns.js';
import type { OfferRepository } from '../repositories/offers.js';
import type { MembershipRepository } from '../repositories/projects.js';
import type { RoleRepository } from '../repositories/roles.js';
import type { TermsRepository } from '../repositories/terms.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { AgreementRecorder } from './agreements.js';
import type { Authz } from './authz.js';
import type { EventRecorder } from './events.js';

export interface TermsServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly terms: TermsRepository;
  readonly memberships: MembershipRepository;
  /** The roles members were picked for, whose offers new terms start from (#95). */
  readonly roles: RoleRepository;
  readonly authz: Authz;
  readonly events: EventRecorder;
  /** Freezes accepted terms into the project's next agreement (#17). */
  readonly agreements: AgreementRecorder;
  /** A launched campaign holds new terms to its currency and its source (#97). */
  readonly campaigns: CampaignRepository;
  /** So do the offers on sale, to theirs (#144). */
  readonly offers: Pick<OfferRepository, 'list'>;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  readonly logger: Logger;
}

export interface ProposeInput extends TermsInput {
  /**
   * The version this one answers. Required while a proposal is open: a counter-offer names the
   * open version. Otherwise optional, to build on an earlier version and keep its deliverables'
   * keys.
   */
  readonly basedOnVersion?: number;
}

export interface ProposalsInput {
  readonly limit?: number;
  readonly cursor?: string | null;
}

/** A diff between two versions, named. */
export interface VersionDiff extends TermsDiff {
  readonly fromVersion: number;
  readonly toVersion: number;
}

/** Whose idea the project is when terms name nobody: its creator, if still in it, else `actor`. */
function conceptOwner(createdBy: string, memberIds: readonly string[], actorId: string): string {
  return memberIds.includes(createdBy) ? createdBy : actorId;
}

function proposalNotFound(): NotFound {
  return new NotFound('proposal_not_found', 'Proposal not found.');
}

function versionCursor(values: readonly CursorValue[]): number {
  const [version] = values;
  if (values.length !== 1 || typeof version !== 'number' || !Number.isInteger(version)) {
    throw invalidCursor();
  }
  return version;
}

/**
 * Negotiating terms (#16). Every change takes the project's row lock first, so versions are
 * numbered one at a time and the last acceptance is counted once. Agents never take part: the
 * policy keeps proposing and answering to the web app.
 */
export class TermsService {
  readonly #deps: TermsServiceDeps;

  constructor(deps: TermsServiceDeps) {
    this.#deps = deps;
  }

  /**
   * Proposes terms: version 1, a counter-offer to the open version (which it supersedes), or a
   * new version after the last one closed. The proposer accepts it at once.
   *
   * @throws Conflict `proposal_open` when a proposal is open and this does not name it
   * @throws InvalidState `proposal_<status>` when it names a version that is no longer open
   * @throws NotFound `proposal_not_found` for a version that does not exist
   * @throws Validation `terms_invalid`
   */
  async propose(actor: Actor, projectId: string, input: ProposeInput): Promise<TermsProposal> {
    const { unitOfWork, authz, terms, memberships, events, ids, clock, logger } = this.#deps;
    const proposal = await unitOfWork.run(async () => {
      const { project } = await authz.require(actor, projectId, 'terms.propose', {
        forUpdate: true,
      });
      const open = await terms.getOpen(projectId);
      const base = await this.#base(projectId, open, input.basedOnVersion);
      const memberIds = (await memberships.list(projectId)).map(({ user }) => user.id);
      const parsed = parseTerms(input, {
        memberIds,
        knownKeys: new Set(base?.deliverables.map(({ key }) => key) ?? []),
        knownSourceKeys: new Set(base?.sources.map(({ key }) => key) ?? []),
        newKey: () => ids.next(),
        defaultConceptOwnerId: conceptOwner(project.createdBy, memberIds, actor.userId),
        lock: campaignLock(await this.#deps.campaigns.byProject(projectId)),
        salesLock: salesLock(await this.#deps.offers.list(projectId)),
      });

      const now = clock.now();
      if (open !== null) await terms.close(open.id, 'superseded', now);
      const created: TermsProposal = {
        id: ids.next(),
        projectId,
        version: (await terms.latestVersion(projectId)) + 1,
        parentVersion: base?.version ?? null,
        proposedBy: actor.userId,
        status: 'open',
        ...parsed,
        acceptances: [{ userId: actor.userId, acceptedAt: now }],
        createdAt: now,
        closedAt: null,
      };
      await terms.insert(created);
      await events.record({
        type: 'terms.proposed',
        projectId,
        actor,
        audience: { kind: 'everyone' },
        payload: {
          proposalId: created.id,
          version: created.version,
          parentVersion: created.parentVersion,
          supersededVersion: open?.version ?? null,
        },
      });
      // A project of one agrees as soon as its member proposes.
      return this.#agreeIfEveryoneAccepted(actor, created);
    });
    logger.info(
      { projectId, version: proposal.version, status: proposal.status },
      'terms proposed',
    );
    return proposal;
  }

  /**
   * Accepts the open version. Accepting again changes nothing. The last member to accept makes
   * it the agreement: `terms.accepted`, once.
   *
   * @throws InvalidState `proposal_<status>` (for example `proposal_superseded`) when the version
   *   is not the open one, or `proposal_outdated` if it no longer covers the members
   */
  async accept(actor: Actor, projectId: string, version: number): Promise<TermsProposal> {
    const { unitOfWork, authz, terms, memberships, events, clock, logger } = this.#deps;
    const proposal = await unitOfWork.run(async () => {
      await authz.require(actor, projectId, 'terms.respond', { forUpdate: true });
      const current = await this.#get(projectId, version);
      assertOpen(current);
      const memberIds = (await memberships.list(projectId)).map(({ user }) => user.id);
      if (!coversMembers(current, memberIds)) {
        throw new Conflict(
          'proposal_outdated',
          'The members changed since this was proposed. Propose terms for everyone.',
        );
      }
      if (!(await terms.addAcceptance(current.id, actor.userId, clock.now()))) return current;
      await events.record({
        type: 'terms.member_accepted',
        projectId,
        actor,
        audience: { kind: 'everyone' },
        payload: { proposalId: current.id, version, userId: actor.userId },
      });
      return this.#agreeIfEveryoneAccepted(actor, await this.#get(projectId, version));
    });
    logger.info({ projectId, version, status: proposal.status }, 'terms accepted by a member');
    return proposal;
  }

  /**
   * Turns the open version down; anyone may then propose again. The proposer withdraws instead.
   *
   * @throws InvalidState `proposal_<status>`; Conflict `own_proposal` for the proposer
   */
  async decline(actor: Actor, projectId: string, version: number): Promise<TermsProposal> {
    return this.#close(actor, projectId, version, 'declined');
  }

  /**
   * Takes back the open version: the proposer, or an owner.
   *
   * @throws Forbidden `not_allowed` for a member who did not propose it
   */
  async withdraw(actor: Actor, projectId: string, version: number): Promise<TermsProposal> {
    return this.#close(actor, projectId, version, 'withdrawn');
  }

  /**
   * The terms a new proposal starts from (#95): what each member's role offers (#91), and the
   * defaults for the rest. A counter-offer or an amendment starts from the version it builds on.
   * It reads only what the project's people already see, so it takes `project.read` like the
   * other reads of the terms, and answers in a done project too.
   */
  async draft(actor: Actor, projectId: string): Promise<Terms> {
    const { authz, memberships, roles } = this.#deps;
    const { project } = await authz.require(actor, projectId, 'project.read');
    const members = await memberships.list(projectId);
    const offers = new Map((await roles.list(projectId)).map(({ id, pay }) => [id, pay]));
    return startingTerms(
      members.map(({ membership }) => ({ userId: membership.userId, roleId: membership.roleId })),
      offers,
      conceptOwner(
        project.createdBy,
        members.map(({ user }) => user.id),
        actor.userId,
      ),
    );
  }

  /** The project's proposals, newest first. */
  async list(
    actor: Actor,
    projectId: string,
    input: ProposalsInput = {},
  ): Promise<Page<TermsProposal>> {
    await this.#deps.authz.require(actor, projectId, 'project.read');
    const page = pageRequest(input);
    const rows = await this.#deps.terms.list(projectId, {
      before: page.after === null ? null : versionCursor(page.after),
      limit: page.limit,
    });
    return toPage(rows, page.limit, ({ version }) => [version]);
  }

  async get(actor: Actor, projectId: string, version: number): Promise<TermsProposal> {
    await this.#deps.authz.require(actor, projectId, 'project.read');
    return this.#get(projectId, version);
  }

  /**
   * What changed from `against` (by default the version this one answers) to `version`.
   *
   * @throws Validation `diff_base_missing` for a first version with nothing to compare against
   */
  async diff(
    actor: Actor,
    projectId: string,
    version: number,
    against?: number,
  ): Promise<VersionDiff> {
    await this.#deps.authz.require(actor, projectId, 'project.read');
    const to = await this.#get(projectId, version);
    const baseVersion = against ?? to.parentVersion;
    if (baseVersion === null) {
      throw new Validation('diff_base_missing', 'Name a version to compare against.', [
        {
          path: 'against',
          code: 'diff_base_missing',
          message: 'This version answers no other; name one to compare against.',
        },
      ]);
    }
    const from = await this.#get(projectId, baseVersion);
    return { fromVersion: from.version, toVersion: to.version, ...diffTerms(from, to) };
  }

  /** Declines or withdraws the open version under the project's lock, and tells the members. */
  async #close(
    actor: Actor,
    projectId: string,
    version: number,
    status: 'declined' | 'withdrawn',
  ): Promise<TermsProposal> {
    const { unitOfWork, authz, events, terms, clock, logger } = this.#deps;
    const proposal = await unitOfWork.run(async () => {
      // Membership first, so strangers learn nothing about the project's terms; then the
      // proposer, whom an `own` grant needs; then the lock, and the proposal again under it.
      await authz.access(actor, projectId);
      const { proposedBy } = await this.#get(projectId, version);
      await authz.require(
        actor,
        projectId,
        status === 'declined' ? 'terms.respond' : 'terms.withdraw',
        {
          forUpdate: true,
          resource: { createdBy: proposedBy },
        },
      );
      const current = await this.#get(projectId, version);
      assertOpen(current);
      if (status === 'declined' && current.proposedBy === actor.userId) {
        throw new Conflict('own_proposal', 'Withdraw your own proposal instead of declining it.');
      }
      const now = clock.now();
      await terms.close(current.id, status, now);
      await events.record({
        type: `terms.${status}`,
        projectId,
        actor,
        audience: { kind: 'everyone' },
        payload: { proposalId: current.id, version, userId: actor.userId },
      });
      return { ...current, status, closedAt: now };
    });
    logger.info({ projectId, version, status }, `terms ${status}`);
    return proposal;
  }

  /** The version a new proposal builds on, checked against the open one. */
  async #base(
    projectId: string,
    open: TermsProposal | null,
    basedOn: number | undefined,
  ): Promise<TermsProposal | null> {
    if (open !== null) {
      if (basedOn === undefined) {
        throw new Conflict(
          'proposal_open',
          `Version ${open.version} is open: answer it, or counter it by naming it.`,
          { details: { openVersion: open.version } },
        );
      }
      if (basedOn !== open.version) assertOpen(await this.#get(projectId, basedOn));
      return open;
    }
    return basedOn === undefined ? null : this.#get(projectId, basedOn);
  }

  async #get(projectId: string, version: number): Promise<TermsProposal> {
    const proposal = await this.#deps.terms.get(projectId, version);
    if (proposal === null) throw proposalNotFound();
    return proposal;
  }

  /**
   * Once every member in the proposal has accepted it, closes it as accepted and freezes it into
   * the project's next agreement (#17), in this same unit: accepted terms always have one.
   */
  async #agreeIfEveryoneAccepted(actor: Actor, proposal: TermsProposal): Promise<TermsProposal> {
    if (awaitingAcceptance(proposal).length > 0) return proposal;
    const { terms, events, agreements, clock } = this.#deps;
    const now = clock.now();
    await terms.close(proposal.id, 'accepted', now);
    await events.record({
      type: 'terms.accepted',
      projectId: proposal.projectId,
      actor,
      audience: { kind: 'everyone' },
      payload: { proposalId: proposal.id, version: proposal.version },
    });
    const accepted: TermsProposal = { ...proposal, status: 'accepted', closedAt: now };
    await agreements.record(accepted, actor, now);
    return accepted;
  }
}

/** Why an open proposal was cancelled: the members changed, or the project is done. */
export type CancelReason =
  'member_joined' | 'member_left' | 'project_completed' | 'project_cancelled';

/**
 * Ends the open proposal when it can no longer be agreed: the people it covers changed (#16), so
 * its split no longer names every member, or the project was completed (#17). The change calls it
 * in its own unit of work, so the two never disagree.
 */
export class ProposalCanceller {
  readonly #deps: Pick<TermsServiceDeps, 'terms' | 'events' | 'clock'>;

  constructor(deps: Pick<TermsServiceDeps, 'terms' | 'events' | 'clock'>) {
    this.#deps = deps;
  }

  async cancelOpen(projectId: string, actor: EventActor, reason: CancelReason): Promise<void> {
    const { terms, events, clock } = this.#deps;
    const open = await terms.getOpen(projectId);
    if (open === null) return;
    await terms.close(open.id, 'cancelled', clock.now());
    await events.record({
      type: 'terms.cancelled',
      projectId,
      actor,
      audience: { kind: 'everyone' },
      payload: { proposalId: open.id, version: open.version, reason },
    });
  }
}
