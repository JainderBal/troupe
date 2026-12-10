import { NotFound, Validation } from '../domain/errors.js';
import { isUuid } from '../domain/ids.js';
import { assertOwnerRemains, type LeaveReason, memberJoining } from '../domain/memberships.js';
import { inWorkspace } from '../domain/policies.js';
import { payeesOf, readyToBePaid } from '../domain/payout-accounts.js';
import type { Membership, Role } from '../domain/projects.js';
import { type EventActor, systemActor } from '../domain/events.js';
import type { Actor } from '../domain/users.js';
import type { Clock } from '../ports/clock.js';
import type { Logger } from '../ports/logger.js';
import type { AgreementRepository } from '../repositories/agreements.js';
import type { PayoutAccountRepository } from '../repositories/payout-accounts.js';
import type {
  MemberListing,
  MembershipRepository,
  ProjectRepository,
} from '../repositories/projects.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { Authz } from './authz.js';
import type { EventRecorder } from './events.js';
import type { ApprovalSettler } from './submissions.js';
import type { TaskUnassigner } from './tasks.js';
import type { ProposalCanceller } from './terms.js';
import type { CancelRequestLapser } from './cancel-request-lapser.js';
import type { CostLapser } from './cost-lapser.js';

export interface MembershipServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly projects: ProjectRepository;
  readonly memberships: MembershipRepository;
  readonly authz: Authz;
  readonly events: EventRecorder;
  /** Ends the open terms proposal when someone leaves: it no longer covers the members. */
  readonly proposals: ProposalCanceller;
  /** A request to cancel the project asked the team with the leaver in it (#99). */
  readonly cancelRequests: Pick<CancelRequestLapser, 'lapseOpen'>;
  /** So did the shared costs not yet released (#42), which the leaver had a share of. */
  readonly costs: Pick<CostLapser, 'lapse'>;
  /** Unassigns the leaver's tasks (#19): nobody else can see them on the board otherwise. */
  readonly tasks: TaskUnassigner;
  /**
   * Approves the work whose approvals meet the rule once an owner leaves or steps down (#34): the
   * approval they would have given is no longer waited for.
   */
  readonly approvals: ApprovalSettler;
  /** With payout accounts, says whether a payout can pay each member the terms pay (#37). */
  readonly agreements: AgreementRepository;
  readonly payoutAccounts: PayoutAccountRepository;
  readonly clock: Clock;
  readonly logger: Logger;
}

/** A current member with their user record, as the service returns members. */
export interface MemberView extends MemberListing {
  /**
   * Whether a payout can pay them now, their payout account being enabled (#37). Null when the
   * agreement in force pays them no money, or none is in force yet. Never any account detail.
   */
  readonly payoutReady: boolean | null;
}

/** What a member shares to be credited (#14): their code, added to public links as `?ref=`. */
export interface Referral {
  readonly refCode: string;
}

function memberNotFound(): NotFound {
  return new NotFound('member_not_found', 'Member not found.');
}

/**
 * Memberships (#14): who is in a project and as what. Every change runs under the project's row
 * lock, so the last-owner rule holds when owners act at the same moment. Ending a membership
 * keeps its row; `member.left` tells later features to clean up after the member.
 */
export class MembershipService {
  readonly #deps: MembershipServiceDeps;

  constructor(deps: MembershipServiceDeps) {
    this.#deps = deps;
  }

  /** The project's current members, earliest joined first. */
  async list(actor: Actor, projectId: string): Promise<MemberView[]> {
    await this.#deps.authz.require(actor, projectId, 'project.read');
    return this.#views(projectId, await this.#deps.memberships.list(projectId));
  }

  /**
   * Makes a member an owner, or an owner a member. Owners only; the last owner cannot step down.
   * Someone still joining (#94) becomes a member only by agreeing the terms.
   *
   * @throws NotFound `member_not_found`
   * @throws Conflict `last_owner` or `member_joining`
   */
  async changeRole(
    actor: Actor,
    projectId: string,
    membershipId: string,
    role: Exclude<Role, 'joining'>,
  ): Promise<MemberView> {
    const { unitOfWork, authz, memberships, logger } = this.#deps;
    const listing = await unitOfWork.run(async () => {
      await authz.require(actor, projectId, 'member.manage', { forUpdate: true });
      const target = await this.#member(projectId, membershipId);
      if (target.role === 'joining') throw memberJoining();
      if (target.role !== role) {
        if (target.role === 'owner') {
          assertOwnerRemains((await memberships.countOwners(projectId)) - 1);
        }
        await this.#setRole(actor, target, role);
      }
      return this.#listing(projectId, membershipId);
    });
    logger.info({ projectId, membershipId, role }, 'member role changed');
    return listing;
  }

  /**
   * Ends someone's membership. Owners only; removing yourself is leaving.
   *
   * @throws NotFound `member_not_found`
   * @throws Conflict `last_owner`
   */
  async remove(actor: Actor, projectId: string, membershipId: string): Promise<void> {
    const { unitOfWork, authz, logger } = this.#deps;
    await unitOfWork.run(async () => {
      await authz.require(actor, projectId, 'member.manage', { forUpdate: true });
      const target = await this.#member(projectId, membershipId);
      await this.#end(actor, target, target.userId === actor.userId ? 'left' : 'removed');
    });
    logger.info({ projectId, membershipId }, 'member removed');
  }

  /**
   * Ends the actor's own membership. An owner must first make someone else an owner.
   *
   * @throws Conflict `last_owner`
   */
  async leave(actor: Actor, projectId: string): Promise<void> {
    const { unitOfWork, authz, logger } = this.#deps;
    await unitOfWork.run(async () => {
      const { membership } = await authz.require(actor, projectId, 'project.leave', {
        forUpdate: true,
      });
      await this.#end(actor, membership, 'left');
    });
    logger.info({ projectId }, 'member left');
  }

  /**
   * Makes another member an owner and the actor a member, in one step. Not someone still joining
   * (#94): the project's owner sees its plan.
   *
   * @throws NotFound `member_not_found`
   * @throws Validation `transfer_to_self`
   * @throws Conflict `member_joining`
   */
  async transferOwnership(
    actor: Actor,
    projectId: string,
    membershipId: string,
  ): Promise<MemberView[]> {
    const { unitOfWork, authz, memberships, logger } = this.#deps;
    const members = await unitOfWork.run(async () => {
      const { membership: own } = await authz.require(actor, projectId, 'member.manage', {
        forUpdate: true,
      });
      const target = await this.#member(projectId, membershipId);
      if (target.id === own.id) {
        throw new Validation('transfer_to_self', 'Choose another member to hand the project to.');
      }
      if (target.role === 'joining') throw memberJoining();
      if (target.role !== 'owner') await this.#setRole(actor, target, 'owner');
      await this.#setRole(actor, own, 'member');
      return this.#views(projectId, await memberships.list(projectId));
    });
    logger.info({ projectId, membershipId }, 'ownership transferred');
    return members;
  }

  /**
   * Puts the actor on the project page (#92), or takes them off it. Owners are on the page
   * whatever they choose; the choice counts if they become a member. Taking yourself off still
   * works once the project is done. Choosing what you chose already changes nothing.
   */
  async showOnPage(actor: Actor, projectId: string, show: boolean): Promise<MemberView> {
    const { unitOfWork, authz, memberships, events, logger } = this.#deps;
    const { listing, changed } = await unitOfWork.run(async () => {
      const { membership } = await authz.require(
        actor,
        projectId,
        show ? 'member.show' : 'member.hide',
        { forUpdate: true },
      );
      const change = membership.showOnPage !== show;
      if (change) {
        await memberships.update({ ...membership, showOnPage: show });
        await events.record({
          type: show ? 'member.page_shown' : 'member.page_hidden',
          projectId,
          actor,
          audience: { kind: 'everyone' },
          payload: { membershipId: membership.id, userId: membership.userId },
        });
      }
      return { listing: await this.#listing(projectId, membership.id), changed: change };
    });
    if (changed) {
      logger.info(
        { projectId, membershipId: listing.membership.id, showOnPage: show },
        'member page choice changed',
      );
    }
    return listing;
  }

  /**
   * The actor's own membership (#94): their tier, which says whether they are still joining, and
   * the role they were picked for.
   */
  async me(actor: Actor, projectId: string): Promise<MemberView> {
    const { membership } = await this.#deps.authz.require(actor, projectId, 'project.read');
    return this.#listing(projectId, membership.id);
  }

  /** The actor's referral code in the project. */
  async referral(actor: Actor, projectId: string): Promise<Referral> {
    const { membership } = await this.#deps.authz.require(actor, projectId, 'project.read');
    return { refCode: membership.refCode };
  }

  /**
   * Ends a deleted user's memberships (the `user.deleted` event, #11). A project they were the
   * last owner of passes to the member who joined earliest. Runs inside the consumer's unit.
   */
  async endForDeletedUser(userId: string): Promise<void> {
    const { projects, memberships, logger } = this.#deps;
    // Project id order, the same in every unit that locks several projects, so none deadlock.
    for (const { projectId } of await memberships.listForUser(userId)) {
      await projects.getForUpdate(projectId);
      const membership = await memberships.get(projectId, userId);
      if (membership === null) continue;
      await this.#end(systemActor(userId), membership, 'account_deleted', { handOver: true });
      logger.info({ projectId, membershipId: membership.id }, 'membership ended: account deleted');
    }
  }

  async #member(projectId: string, membershipId: string): Promise<Membership> {
    const membership = isUuid(membershipId)
      ? await this.#deps.memberships.getById(projectId, membershipId)
      : null;
    if (membership === null) throw memberNotFound();
    return membership;
  }

  async #listing(projectId: string, membershipId: string): Promise<MemberView> {
    const listing = (await this.#deps.memberships.list(projectId)).find(
      ({ membership }) => membership.id === membershipId,
    );
    if (listing === undefined) throw memberNotFound();
    const [view] = await this.#views(projectId, [listing]);
    if (view === undefined) throw memberNotFound();
    return view;
  }

  /** Members, each with whether a payout can pay them now (#37). */
  async #views(projectId: string, listings: readonly MemberListing[]): Promise<MemberView[]> {
    const agreement = await this.#deps.agreements.current(projectId);
    const payees = new Set(agreement === null ? [] : payeesOf(agreement.split));
    const accounts = await this.#deps.payoutAccounts.many([...payees]);
    const ready = new Set(accounts.filter(readyToBePaid).map((account) => account.userId));
    return listings.map((listing) => ({
      ...listing,
      payoutReady: payees.has(listing.user.id) ? ready.has(listing.user.id) : null,
    }));
  }

  async #setRole(actor: EventActor, membership: Membership, role: Role): Promise<Membership> {
    const changed: Membership = { ...membership, role };
    await this.#deps.memberships.update(changed);
    await this.#deps.events.record({
      type: 'member.role_changed',
      projectId: membership.projectId,
      actor,
      audience: { kind: 'everyone' },
      payload: {
        membershipId: membership.id,
        userId: membership.userId,
        from: membership.role,
        to: role,
      },
    });
    if (membership.role === 'owner' && role !== 'owner') {
      await this.#deps.approvals.settle(membership.projectId, actor);
    }
    return changed;
  }

  /**
   * Ends a membership under the project's lock. The last owner may not go, unless `handOver`
   * (an account deletion), which passes the project to the earliest-joined member left: one who
   * works in it, or else someone still joining (#94), as a project always has an owner.
   */
  async #end(
    actor: EventActor,
    membership: Membership,
    reason: LeaveReason,
    options: { readonly handOver?: boolean } = {},
  ): Promise<void> {
    const { memberships, events, proposals, cancelRequests, costs, tasks, clock } = this.#deps;
    const { projectId } = membership;
    const ownersAfter =
      (await memberships.countOwners(projectId)) - (membership.role === 'owner' ? 1 : 0);
    if (options.handOver !== true) assertOwnerRemains(ownersAfter);
    await memberships.update({ ...membership, leftAt: clock.now() });
    await proposals.cancelOpen(projectId, actor, 'member_left');
    if (inWorkspace(membership.role)) {
      await cancelRequests.lapseOpen(projectId, actor, 'member_left');
      await costs.lapse(projectId, actor, 'member_left');
    }
    await tasks.unassignLeaver(projectId, membership.userId, actor);

    const remaining = await memberships.list(projectId);
    const heir =
      ownersAfter === 0
        ? (remaining.find(({ membership: left }) => inWorkspace(left.role)) ?? remaining[0])
        : undefined;
    await events.record({
      type: 'member.left',
      projectId,
      actor,
      // The member who left is told too, though no longer a member.
      audience: {
        kind: 'users',
        userIds: [membership.userId, ...remaining.map(({ user }) => user.id)],
      },
      payload: { membershipId: membership.id, userId: membership.userId, reason },
    });
    if (heir !== undefined) {
      await this.#setRole(actor, heir.membership, 'owner');
    }
    if (membership.role === 'owner') await this.#deps.approvals.settle(projectId, actor);
  }
}
