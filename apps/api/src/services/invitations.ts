import { Conflict, Forbidden, InvalidState, NotFound } from '../domain/errors.js';
import { type EventActor, systemActor } from '../domain/events.js';
import { isUuid } from '../domain/ids.js';
import {
  assertTransition,
  emailHint,
  expiryFrom,
  hasLapsed,
  type Invitation,
  type InvitationStatus,
  type Invitee,
  MAX_MEMBERS,
  MAX_OPEN_INVITATIONS,
  parseInvitee,
} from '../domain/invitations.js';
import {
  type CursorValue,
  invalidCursor,
  type Page,
  pageRequest,
  toPage,
} from '../domain/pagination.js';
import { decide } from '../domain/policies.js';
import type { Membership, Project } from '../domain/projects.js';
import { type Actor, reaches, type User } from '../domain/users.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { Logger } from '../ports/logger.js';
import type { RefCodeGenerator } from '../ports/ref-codes.js';
import type { InvitationRepository } from '../repositories/invitations.js';
import type { MembershipRepository, ProjectRepository } from '../repositories/projects.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { UserRepository } from '../repositories/users.js';
import { assertAllowed, assertWebActor, type Authz } from './authz.js';
import type { EmailService } from './email/email-service.js';
import { invitationEmail } from './email/invitation.js';
import type { EventRecorder } from './events.js';
import { hashSecretToken, newSecretToken } from './secret-tokens.js';
import type { ProposalCanceller } from './terms.js';

export interface InvitationServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly invitations: InvitationRepository;
  readonly projects: ProjectRepository;
  readonly memberships: MembershipRepository;
  readonly users: UserRepository;
  readonly authz: Authz;
  readonly events: EventRecorder;
  /** Ends the open terms proposal when someone joins: it no longer covers the members. */
  readonly proposals: ProposalCanceller;
  readonly email: EmailService;
  readonly ids: IdGenerator;
  readonly refCodes: RefCodeGenerator;
  readonly clock: Clock;
  readonly logger: Logger;
  /** The web app, for the links in invitation emails. */
  readonly webUrl: string;
}

/** An invitation with the people in it, as the API shows it. */
export interface InvitationView {
  readonly invitation: Invitation;
  /** The invited user: the handle's holder, or whoever claimed an email invitation. */
  readonly invitee: User | null;
  /** The owner who sent it; null while it is a suggestion. */
  readonly sender: User | null;
  /** The member who suggested it, when it began as a member's suggestion. */
  readonly suggester: User | null;
  readonly project: Pick<Project, 'id' | 'title'>;
}

/** An invitation just sent or suggested, with its link while Troupe sends no email. */
export interface SentInvitationView extends InvitationView {
  /**
   * The invitation's link, for an owner to pass on themselves, only while email is off
   * (`EMAIL_MODE=disabled`, #32); otherwise null, as it is for an invitation by handle or a
   * suggestion. Only the invited address can claim it.
   */
  readonly link: string | null;
}

/** What the holder of an email link may see before signing in. */
export interface InvitationPreview {
  readonly projectTitle: string;
  readonly inviterName: string;
  readonly emailHint: string;
  readonly expiresAt: Date;
}

export interface ProjectInvitationsInput {
  readonly status?: InvitationStatus;
  readonly limit?: number;
  readonly cursor?: string | null;
}

/** How many expired invitations one sweep closes. */
export const EXPIRY_BATCH = 500;

function invitationNotFound(): NotFound {
  return new NotFound('invitation_not_found', 'Invitation not found.');
}

function invitationCursor(values: readonly CursorValue[]): string {
  const [id] = values;
  if (values.length !== 1 || typeof id !== 'string' || !isUuid(id)) throw invalidCursor();
  return id;
}

/**
 * Invitations (#15). Owners send; members suggest and an owner approves. Every change runs under
 * the project's row lock. Joining adds the membership in the same unit as the acceptance, and
 * reuses the row of someone who left, with their referral code.
 */
export class InvitationService {
  readonly #deps: InvitationServiceDeps;

  constructor(deps: InvitationServiceDeps) {
    this.#deps = deps;
  }

  /**
   * Invites a creator by handle or anyone by email. An owner's invitation is sent at once; a
   * member's is a suggestion until an owner approves it.
   *
   * @throws Validation `invitation_invalid`
   * @throws NotFound `creator_not_found` for a handle nobody holds
   * @throws Conflict `invite_self`, `already_member`, `invitation_exists`,
   *   `too_many_invitations` or `project_full`
   */
  async create(
    actor: Actor,
    projectId: string,
    input: { readonly handle?: string; readonly email?: string },
  ): Promise<SentInvitationView> {
    const invitee = parseInvitee(input);
    const { unitOfWork, authz, invitations, clock, ids, logger } = this.#deps;
    const view = await unitOfWork.run(async (): Promise<SentInvitationView> => {
      const access = await authz.access(actor, projectId, { forUpdate: true });
      const subject = {
        actorId: actor.userId,
        via: actor.via,
        role: access.membership.role,
        status: access.project.status,
      };
      const sends = decide('invite.create', subject).allowed;
      assertAllowed(actor, access, sends ? 'invite.create' : 'invite.suggest');

      const target = await this.#resolve(actor, projectId, invitee);
      if ((await invitations.countOpen(projectId)) >= MAX_OPEN_INVITATIONS) {
        throw new Conflict(
          'too_many_invitations',
          `A project can have ${MAX_OPEN_INVITATIONS} open invitations. Revoke some first.`,
        );
      }
      await this.#assertRoom(projectId);

      const now = clock.now();
      let invitation: Invitation = {
        id: ids.next(),
        projectId,
        inviteeUserId: target.user?.id ?? null,
        inviteeEmail: target.email,
        invitedBy: actor.userId,
        approvedBy: sends ? actor.userId : null,
        status: sends ? 'pending' : 'suggested',
        tokenHash: null,
        expiresAt: expiryFrom(now),
        createdAt: now,
        updatedAt: now,
        respondedAt: null,
      };
      const token = sends ? this.#token(invitation) : null;
      invitation = { ...invitation, tokenHash: token?.hash ?? null };
      await invitations.insert(invitation);
      let link: string | null = null;
      if (sends) {
        link = await this.#send(actor, invitation, access.project, token?.token ?? null);
      } else {
        await this.#record('invitation.suggested', actor, invitation);
      }
      return { ...(await this.#views([invitation], [access.project]))[0]!, link };
    });
    logger.info(
      { projectId, invitationId: view.invitation.id, status: view.invitation.status },
      'invitation created',
    );
    return view;
  }

  /**
   * Sends a member's suggestion: owners only.
   *
   * @throws InvalidState unless it is a suggestion; Gone once it has lapsed
   */
  async approve(
    actor: Actor,
    projectId: string,
    invitationId: string,
  ): Promise<SentInvitationView> {
    let link: string | null = null;
    const view = await this.#ownerChange(
      actor,
      projectId,
      invitationId,
      'invitation approved',
      async (invitation, project) => {
        assertTransition(invitation, 'pending', this.#deps.clock.now());
        await this.#assertNotMember(projectId, invitation.inviteeUserId);
        await this.#assertRoom(projectId);
        const now = this.#deps.clock.now();
        const pending: Invitation = {
          ...invitation,
          status: 'pending',
          approvedBy: actor.userId,
          expiresAt: expiryFrom(now),
          updatedAt: now,
        };
        const token = this.#token(pending);
        const sent: Invitation = { ...pending, tokenHash: token?.hash ?? null };
        await this.#deps.invitations.update(sent);
        link = await this.#send(actor, sent, project, token?.token ?? null);
        return sent;
      },
    );
    return { ...view, link };
  }

  /** Withdraws an open invitation or suggestion: owners only. */
  async revoke(actor: Actor, projectId: string, invitationId: string): Promise<InvitationView> {
    return this.#ownerChange(
      actor,
      projectId,
      invitationId,
      'invitation revoked',
      async (invitation) => {
        assertTransition(invitation, 'revoked', this.#deps.clock.now());
        const revoked: Invitation = {
          ...invitation,
          status: 'revoked',
          updatedAt: this.#deps.clock.now(),
        };
        await this.#deps.invitations.update(revoked);
        await this.#record('invitation.revoked', actor, revoked);
        return revoked;
      },
    );
  }

  /**
   * Sends a pending (or expired) invitation again, with a new link and a new expiry. The old
   * link stops working.
   *
   * @throws InvalidState `invitation_<status>` for one that is not pending or expired
   */
  async resend(actor: Actor, projectId: string, invitationId: string): Promise<SentInvitationView> {
    let link: string | null = null;
    const view = await this.#ownerChange(
      actor,
      projectId,
      invitationId,
      'invitation resent',
      async (invitation, project) => {
        if (invitation.status !== 'pending' && invitation.status !== 'expired') {
          throw new InvalidState(
            `invitation_${invitation.status}`,
            'Only a sent invitation that is still open, or has expired, can be sent again.',
            { details: { status: invitation.status } },
          );
        }
        if (invitation.status === 'expired') {
          if ((await this.#deps.invitations.countOpen(projectId)) >= MAX_OPEN_INVITATIONS) {
            throw new Conflict('too_many_invitations', 'Revoke some open invitations first.');
          }
          await this.#assertNotMember(projectId, invitation.inviteeUserId);
        }
        const now = this.#deps.clock.now();
        const reopened: Invitation = {
          ...invitation,
          status: 'pending',
          expiresAt: expiryFrom(now),
          updatedAt: now,
        };
        const token = this.#token(reopened);
        const resent: Invitation = { ...reopened, tokenHash: token?.hash ?? null };
        await this.#deps.invitations.update(resent);
        link = await this.#send(actor, resent, project, token?.token ?? null);
        return resent;
      },
    );
    return { ...view, link };
  }

  /** The project's invitations, newest first: members see them all. */
  async listForProject(
    actor: Actor,
    projectId: string,
    input: ProjectInvitationsInput = {},
  ): Promise<Page<InvitationView>> {
    const { project } = await this.#deps.authz.require(actor, projectId, 'workspace.read');
    const page = pageRequest(input);
    const rows = await this.#deps.invitations.listForProject(projectId, {
      status: input.status ?? null,
      after: page.after === null ? null : invitationCursor(page.after),
      limit: page.limit,
    });
    const result = toPage(rows, page.limit, (row) => [row.id]);
    return { items: await this.#views(result.items, [project]), nextCursor: result.nextCursor };
  }

  /** Invitations waiting for the actor's answer, newest first. */
  async listMine(actor: Actor): Promise<InvitationView[]> {
    const { invitations, projects, clock } = this.#deps;
    const now = clock.now();
    const pending = (await invitations.listPendingForUser(actor.userId)).filter(
      (invitation) => !hasLapsed(invitation, now) && reaches(actor, invitation.projectId),
    );
    const found = await Promise.all(
      [...new Set(pending.map(({ projectId }) => projectId))].map((id) => projects.get(id)),
    );
    return this.#views(
      pending,
      found.filter((project) => project !== null),
    );
  }

  /**
   * Joins the project: the invitation must be addressed to the actor (by handle, or claimed).
   *
   * @throws NotFound `invitation_not_found`
   * @throws Gone `invitation_expired`; InvalidState for one already answered or withdrawn
   * @throws Conflict `already_member` or `project_full`; InvalidState `project_done`
   */
  async accept(actor: Actor, invitationId: string): Promise<InvitationView> {
    assertWebActor(actor);
    const { unitOfWork, invitations, memberships, ids, refCodes, clock, logger } = this.#deps;
    const view = await unitOfWork.run(async () => {
      const { invitation, project } = await this.#lockForInvitee(actor, invitationId);
      const now = clock.now();
      assertTransition(invitation, 'accepted', now);
      if (project.status === 'done') {
        throw new InvalidState('project_done', 'This project is done, so it no longer changes.');
      }
      await this.#assertNotMember(project.id, actor.userId);
      await this.#assertRoom(project.id);

      const previous = await memberships.getIncludingEnded(project.id, actor.userId);
      let membership: Membership;
      if (previous === null) {
        membership = {
          id: ids.next(),
          projectId: project.id,
          userId: actor.userId,
          role: 'member',
          roleId: null,
          refCode: refCodes.next(),
          showOnPage: false,
          joinedAt: now,
          leftAt: null,
        };
        await memberships.insert(membership);
      } else {
        // Someone who left comes back on their old row, with the same referral code, and
        // chooses again whether the page shows them.
        membership = {
          ...previous,
          role: 'member',
          showOnPage: false,
          joinedAt: now,
          leftAt: null,
        };
        await memberships.update(membership);
      }
      const accepted: Invitation = {
        ...invitation,
        status: 'accepted',
        respondedAt: now,
        updatedAt: now,
      };
      await invitations.update(accepted);
      await this.#deps.proposals.cancelOpen(project.id, actor, 'member_joined');
      await this.#record('invitation.accepted', actor, accepted);
      await this.#deps.events.record({
        type: 'member.joined',
        projectId: project.id,
        actor,
        audience: { kind: 'everyone' },
        payload: { membershipId: membership.id, userId: actor.userId, invitationId },
      });
      return (await this.#views([accepted], [project]))[0]!;
    });
    logger.info({ projectId: view.project.id, invitationId }, 'invitation accepted');
    return view;
  }

  /** Turns the invitation down. */
  async decline(actor: Actor, invitationId: string): Promise<InvitationView> {
    assertWebActor(actor);
    const { unitOfWork, invitations, clock, logger } = this.#deps;
    const view = await unitOfWork.run(async () => {
      const { invitation, project } = await this.#lockForInvitee(actor, invitationId);
      const now = clock.now();
      assertTransition(invitation, 'declined', now);
      const declined: Invitation = {
        ...invitation,
        status: 'declined',
        respondedAt: now,
        updatedAt: now,
      };
      await invitations.update(declined);
      await this.#record('invitation.declined', actor, declined);
      return (await this.#views([declined], [project]))[0]!;
    });
    logger.info({ projectId: view.project.id, invitationId }, 'invitation declined');
    return view;
  }

  /**
   * What an email link is for, before its holder signs in: no ids, and the address only as a
   * hint.
   *
   * @throws NotFound `invitation_not_found`; Gone `invitation_expired`; InvalidState once closed
   */
  async preview(token: string): Promise<InvitationPreview> {
    const { invitations, projects, users, clock } = this.#deps;
    const invitation = await invitations.getByTokenHash(hashSecretToken(token));
    if (invitation === null || invitation.inviteeEmail === null) throw invitationNotFound();
    assertTransition(invitation, 'accepted', clock.now());
    const [project, inviter] = await Promise.all([
      projects.get(invitation.projectId),
      users.get(invitation.approvedBy ?? invitation.invitedBy),
    ]);
    if (project === null) throw invitationNotFound();
    return {
      projectTitle: project.title,
      inviterName: inviter?.displayName ?? 'A creator',
      emailHint: emailHint(invitation.inviteeEmail),
      expiresAt: invitation.expiresAt,
    };
  }

  /**
   * Attaches an email invitation to the signed-in user, whose verified address must be the one
   * it was sent to. They then accept or decline it like any other.
   *
   * @throws Forbidden `email_unverified` or `email_mismatch`
   * @throws Conflict `invitation_claimed` when someone else claimed it
   */
  async claim(actor: Actor, token: string): Promise<InvitationView> {
    assertWebActor(actor);
    const { unitOfWork, invitations, projects, users, clock, logger } = this.#deps;
    const view = await unitOfWork.run(async () => {
      const found = await invitations.getByTokenHash(hashSecretToken(token));
      if (found === null || found.inviteeEmail === null) throw invitationNotFound();
      const project = await projects.getForUpdate(found.projectId);
      const invitation = await invitations.get(found.id);
      if (project === null || invitation === null || invitation.tokenHash !== found.tokenHash) {
        throw invitationNotFound();
      }
      assertTransition(invitation, 'accepted', clock.now());

      const user = await users.get(actor.userId);
      if (user === null || user.email === null || !user.emailVerified) {
        throw new Forbidden('email_unverified', 'Verify your email address first.');
      }
      // Users' addresses are stored normalized, as invitations' are (`userFieldsFrom`).
      if (user.email !== invitation.inviteeEmail) {
        throw new Forbidden(
          'email_mismatch',
          'This invitation was sent to another email address. Sign in with that one.',
        );
      }
      if (invitation.inviteeUserId === actor.userId)
        return (await this.#views([invitation], [project]))[0]!;
      if (invitation.inviteeUserId !== null) {
        throw new Conflict('invitation_claimed', 'Someone else already claimed this invitation.');
      }
      const claimed: Invitation = {
        ...invitation,
        inviteeUserId: actor.userId,
        updatedAt: clock.now(),
      };
      await invitations.update(claimed);
      return (await this.#views([claimed], [project]))[0]!;
    });
    logger.info(
      { projectId: view.project.id, invitationId: view.invitation.id },
      'invitation claimed',
    );
    return view;
  }

  /** Closes open invitations past their expiry (the `invitations.expire` job). */
  async expireDue(): Promise<number> {
    const { unitOfWork, invitations, events, clock, logger } = this.#deps;
    const expired = await unitOfWork.run(async () => {
      const closed = await invitations.expireDue(clock.now(), EXPIRY_BATCH);
      for (const invitation of closed) {
        await events.record({
          type: 'invitation.expired',
          projectId: invitation.projectId,
          actor: systemActor(invitation.invitedBy),
          audience: { kind: 'owners' },
          payload: { invitationId: invitation.id },
        });
      }
      return closed.length;
    });
    if (expired > 0) logger.info({ expired }, 'invitations expired');
    return expired;
  }

  /** Runs an owner's change to one invitation under the project's lock. */
  async #ownerChange(
    actor: Actor,
    projectId: string,
    invitationId: string,
    message: string,
    change: (invitation: Invitation, project: Project) => Promise<Invitation>,
  ): Promise<InvitationView> {
    const { unitOfWork, authz, invitations, logger } = this.#deps;
    const view = await unitOfWork.run(async () => {
      const { project } = await authz.require(actor, projectId, 'invite.create', {
        forUpdate: true,
      });
      const invitation = isUuid(invitationId) ? await invitations.get(invitationId) : null;
      if (invitation === null || invitation.projectId !== projectId) throw invitationNotFound();
      const changed = await change(invitation, project);
      return (await this.#views([changed], [project]))[0]!;
    });
    logger.info({ projectId, invitationId }, message);
    return view;
  }

  /** The actor's invitation and its project, locked: the invitee is the only one who answers. */
  async #lockForInvitee(
    actor: Actor,
    invitationId: string,
  ): Promise<{ invitation: Invitation; project: Project }> {
    const { invitations, projects } = this.#deps;
    const mine = (row: Invitation | null): row is Invitation =>
      row !== null && row.inviteeUserId === actor.userId && row.status !== 'suggested';
    const found = isUuid(invitationId) ? await invitations.get(invitationId) : null;
    if (!mine(found)) throw invitationNotFound();
    const project = await projects.getForUpdate(found.projectId);
    const invitation = await invitations.get(invitationId);
    if (project === null || !mine(invitation)) throw invitationNotFound();
    return { invitation, project };
  }

  /** The invited user (by handle) or address (by email), checked against the project. */
  async #resolve(
    actor: Actor,
    projectId: string,
    invitee: Invitee,
  ): Promise<{ user: User | null; email: string | null }> {
    const { users, invitations } = this.#deps;
    if (invitee.kind === 'handle') {
      const user = await users.getByHandle(invitee.handle);
      if (user === null || user.deletedAt !== null) {
        throw new NotFound('creator_not_found', 'No creator has that handle.');
      }
      if (user.id === actor.userId) throw inviteSelf();
      await this.#assertNotMember(projectId, user.id);
      if ((await invitations.findOpen(projectId, { userId: user.id })) !== null) {
        throw new Conflict('invitation_exists', 'This person already has an open invitation.');
      }
      return { user, email: null };
    }
    const own = await users.get(actor.userId);
    if (own?.email === invitee.email) throw inviteSelf();
    if ((await invitations.findOpen(projectId, { email: invitee.email })) !== null) {
      throw new Conflict('invitation_exists', 'This person already has an open invitation.');
    }
    return { user: null, email: invitee.email };
  }

  async #assertNotMember(projectId: string, userId: string | null): Promise<void> {
    if (userId !== null && (await this.#deps.memberships.get(projectId, userId)) !== null) {
      throw new Conflict('already_member', 'This person is already in the project.');
    }
  }

  async #assertRoom(projectId: string): Promise<void> {
    if ((await this.#deps.memberships.count(projectId)) >= MAX_MEMBERS) {
      throw new Conflict('project_full', `A project can have ${MAX_MEMBERS} members.`);
    }
  }

  /** A new link for an email invitation; invitations by handle need none. */
  #token(invitation: Invitation): { token: string; hash: string } | null {
    return invitation.inviteeEmail === null || invitation.inviteeUserId !== null
      ? null
      : newSecretToken();
  }

  /**
   * Records that the invitation went out. An invitation to an address nobody has claimed is
   * emailed here, as its link carries the token; an invitee with an account hears through their
   * notifications (#25), in the app and by email as they chose. Returns the link while email is
   * off, for the owner to pass on themselves (#32); otherwise null.
   */
  async #send(
    actor: EventActor,
    invitation: Invitation,
    project: Project,
    token: string | null,
  ): Promise<string | null> {
    const { email, users, webUrl } = this.#deps;
    let link: string | null = null;
    if (token !== null && invitation.inviteeEmail !== null) {
      const inviter = await users.get(invitation.approvedBy ?? invitation.invitedBy);
      // In the fragment, which browsers never send to a server or a referrer.
      const url = `${webUrl}/invitations/claim#token=${token}`;
      const queued = await email.queue({
        to: invitation.inviteeEmail,
        template: invitationEmail,
        data: {
          inviterName: inviter?.displayName ?? 'A creator',
          projectTitle: project.title,
          url,
          openUntil: invitation.expiresAt.toISOString().slice(0, 10),
        },
      });
      if (!queued.queued && queued.reason === 'disabled') link = url;
    }
    await this.#record('invitation.sent', actor, invitation);
    return link;
  }

  async #record(type: string, actor: EventActor, invitation: Invitation): Promise<void> {
    await this.#deps.events.record({
      type,
      projectId: invitation.projectId,
      actor,
      audience: type === 'invitation.accepted' ? { kind: 'members' } : { kind: 'owners' },
      payload: { invitationId: invitation.id, status: invitation.status },
    });
  }

  async #views(
    rows: readonly Invitation[],
    projects: readonly Pick<Project, 'id' | 'title'>[],
  ): Promise<InvitationView[]> {
    const ids = rows.flatMap((row) => [row.inviteeUserId, row.invitedBy, row.approvedBy]);
    const found = await this.#deps.users.getMany([...new Set(ids.filter((id) => id !== null))]);
    const people = new Map(found.map((user) => [user.id, user]));
    const person = (id: string | null) => (id === null ? null : (people.get(id) ?? null));
    const byId = new Map(projects.map((project) => [project.id, project]));
    return rows.flatMap((invitation) => {
      const project = byId.get(invitation.projectId);
      if (project === undefined) return [];
      const suggested = invitation.invitedBy !== invitation.approvedBy;
      return [
        {
          invitation,
          invitee: person(invitation.inviteeUserId),
          sender: person(invitation.approvedBy),
          suggester: suggested ? person(invitation.invitedBy) : null,
          project: { id: project.id, title: project.title },
        },
      ];
    });
  }
}

function inviteSelf() {
  return new Conflict('invite_self', 'You are already in this project.');
}
