import type { Application } from '../domain/applications.js';
import { awaiting } from '../domain/cancel-requests.js';
import { NotFound } from '../domain/errors.js';
import { type DomainEvent, type EventChannel, systemActor } from '../domain/events.js';
import { isUuid } from '../domain/ids.js';
import type { Invitation } from '../domain/invitations.js';
import { formatMoney } from '../domain/money.js';
import {
  NOTIFICATION_CREATED,
  type Notice,
  type Notification,
  type NotificationContent,
  type NotificationPreference,
  noticeOf,
  parsePreferences,
  preferencesFrom,
  type Recipients,
  settingFor,
} from '../domain/notifications.js';
import {
  type Page,
  pageRequest,
  type TimePosition,
  timeCursor,
  timePosition,
  toPage,
} from '../domain/pagination.js';
import type { Project } from '../domain/projects.js';
import { monthInWords } from '../domain/settle-ups.js';
import { type Actor, reaches, type User } from '../domain/users.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { Logger } from '../ports/logger.js';
import type { ApplicationRepository } from '../repositories/applications.js';
import type { CancelRequestRepository } from '../repositories/cancel-requests.js';
import type { InvitationRepository } from '../repositories/invitations.js';
import type { NotificationRepository } from '../repositories/notifications.js';
import type {
  MemberListing,
  MembershipRepository,
  ProjectRepository,
} from '../repositories/projects.js';
import type { TermsRepository } from '../repositories/terms.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { UserRepository } from '../repositories/users.js';
import { assertWebActor } from './authz.js';
import type { EmailService } from './email/email-service.js';
import { invitationEmail } from './email/invitation.js';
import {
  applicationAcceptedEmail,
  applicationDeclinedEmail,
  applicationReceivedEmail,
  assignmentEmail,
  campaignEndedEmail,
  contributionReminderEmail,
  contributionRequestedEmail,
  costReceiptOverdueEmail,
  costReleaseHeldEmail,
  cancelRequestedEmail,
  changesRequestedEmail,
  mentionEmail,
  payoutAccountNeededEmail,
  payoutHeldEmail,
  settleUpDueEmail,
  payoutProposedEmail,
  projectCancelledEmail,
  reconciliationMismatchEmail,
  releaseDayEmail,
  shipByWarningEmail,
  submissionApprovedEmail,
  suggestionEmail,
  termsWaitingEmail,
} from './email/notifications.js';
import type { EventRecorder } from './events.js';
import { payoutSettingsUrl } from './payout-accounts.js';

export interface NotificationServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly notifications: NotificationRepository;
  readonly users: UserRepository;
  readonly projects: ProjectRepository;
  readonly memberships: MembershipRepository;
  readonly invitations: InvitationRepository;
  readonly terms: TermsRepository;
  readonly applications: ApplicationRepository;
  /** Requests to cancel a project (#99), whose members are asked while one is open. */
  readonly cancelRequests: CancelRequestRepository;
  readonly events: EventRecorder;
  readonly email: EmailService;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  readonly logger: Logger;
  /** The web app's origin, which emails link to. */
  readonly webUrl: string;
}

/** What delivering one event did. */
export interface Delivery {
  /** Notifications added. */
  readonly notified: number;
  /** Emails queued. */
  readonly emailed: number;
  /** Notifications deleted, for someone who left a project or deleted their account. */
  readonly forgotten: number;
}

/** The most unread notifications one look at what's waiting reads. */
const WAITING_LIMIT = 50;

const NOTHING: Delivery = { notified: 0, emailed: 0, forgotten: 0 };

export interface NotificationView {
  readonly notification: Notification;
  /** Who caused it; a deleted account shows as such. */
  readonly actor: User | null;
  /** The project it is about, by its title now. */
  readonly project: Pick<Project, 'id' | 'title'> | null;
}

export interface InboxInput {
  readonly unreadOnly?: boolean;
  readonly limit?: number;
  readonly cursor?: string | null;
}

export interface ReadAllInput {
  /** Up to this notification, the newest the person has seen; all of them when left out. */
  readonly notificationId?: string;
}

/** Who an event notifies, and the invitation it is about, for its email. */
interface Resolved {
  readonly userIds: readonly string[];
  readonly invitation: Invitation | null;
  readonly application: Application | null;
}

const NOBODY: Resolved = { userIds: [], invitation: null, application: null };

function notificationNotFound(): NotFound {
  return new NotFound('notification_not_found', 'You have no such notification.');
}

/**
 * The notification center (#25). The notification consumer hands it events; it decides who is
 * told, keeps a notification for each of them who wants one in the app, and emails those who keep
 * email on for the type. People read, mark read and choose what they get through the API.
 */
export class NotificationService {
  readonly #deps: NotificationServiceDeps;

  constructor(deps: NotificationServiceDeps) {
    this.#deps = deps;
  }

  /**
   * Acts on one event: notifies the people it is for, or forgets what someone who left was told.
   * An event delivered again notifies nobody again. Runs in the caller's unit, or one of its own.
   */
  async deliver(event: DomainEvent): Promise<Delivery> {
    const notice = noticeOf(event);
    if (notice === null) return NOTHING;
    const { unitOfWork, notifications, logger } = this.#deps;
    const delivery = await unitOfWork.run(async (): Promise<Delivery> => {
      switch (notice.kind) {
        case 'forget_member':
          return {
            ...NOTHING,
            forgotten: await notifications.deleteForMember(notice.projectId, notice.userId),
          };
        case 'forget_user':
          return { ...NOTHING, forgotten: await notifications.deleteForUser(notice.userId) };
        case 'notify':
          return this.#notify(event, notice);
      }
    });
    if (delivery.notified + delivery.emailed + delivery.forgotten > 0) {
      logger.info(
        { eventId: event.id, eventType: event.type, ...delivery },
        'notifications delivered',
      );
    }
    return delivery;
  }

  /**
   * The caller's notifications, newest first.
   *
   * @throws Forbidden `agent_not_allowed` for an agent
   * @throws Validation `invalid_cursor`
   */
  async list(actor: Actor, input: InboxInput = {}): Promise<Page<NotificationView>> {
    assertWebActor(actor);
    const page = pageRequest(input);
    const rows = await this.#deps.notifications.list(actor.userId, {
      unreadOnly: input.unreadOnly === true,
      before: page.after === null ? null : timePosition(page.after),
      limit: page.limit,
    });
    return toPage(await this.#views(rows), page.limit, ({ notification }) =>
      timeCursor(notification),
    );
  }

  /**
   * What waits for the actor: their unread notifications, newest first, for their Claude Code to
   * start a session with. Reading them changes nothing: they stay unread on the web. A token
   * limited to one project (#26) hears of that project only, and so does asking for one.
   */
  async waiting(actor: Actor, projectId: string | null = null): Promise<NotificationView[]> {
    const rows = await this.#deps.notifications.list(actor.userId, {
      unreadOnly: true,
      before: null,
      limit: WAITING_LIMIT,
    });
    return this.#views(
      rows.filter(
        (row) =>
          row.projectId !== null &&
          reaches(actor, row.projectId) &&
          (projectId === null || row.projectId === projectId),
      ),
    );
  }

  /** @throws Forbidden `agent_not_allowed` for an agent */
  async unreadCount(actor: Actor): Promise<number> {
    assertWebActor(actor);
    return this.#deps.notifications.countUnread(actor.userId);
  }

  /**
   * Marks one of the caller's notifications read. One read already keeps when it was first read.
   *
   * @throws Forbidden `agent_not_allowed` for an agent
   * @throws NotFound `notification_not_found`, for someone else's too
   */
  async markRead(actor: Actor, notificationId: string): Promise<void> {
    assertWebActor(actor);
    const { notifications, clock } = this.#deps;
    const found =
      isUuid(notificationId) &&
      (await notifications.markRead(actor.userId, notificationId, clock.now()));
    if (!found) throw notificationNotFound();
  }

  /**
   * Marks read every unread notification of the caller, or those up to one they name: what
   * arrived after the newest they saw stays unread. Returns how many it marked.
   *
   * @throws Forbidden `agent_not_allowed` for an agent
   * @throws NotFound `notification_not_found` for a notification they do not have
   */
  async markAllRead(actor: Actor, input: ReadAllInput = {}): Promise<number> {
    assertWebActor(actor);
    const { unitOfWork, notifications, clock } = this.#deps;
    return unitOfWork.run(async () => {
      let upTo: TimePosition | null = null;
      if (input.notificationId !== undefined) {
        const newest = isUuid(input.notificationId)
          ? await notifications.get(actor.userId, input.notificationId)
          : null;
        if (newest === null) throw notificationNotFound();
        upTo = { createdAt: newest.createdAt, id: newest.id };
      }
      return notifications.markAllRead(actor.userId, upTo, clock.now());
    });
  }

  /**
   * The caller's choice for every type, in a fixed order.
   *
   * @throws Forbidden `agent_not_allowed` for an agent
   */
  async preferences(actor: Actor): Promise<readonly NotificationPreference[]> {
    assertWebActor(actor);
    return preferencesFrom(await this.#deps.notifications.preferences(actor.userId));
  }

  /**
   * Changes the caller's choice for the types given; the others stay as they were. Returns every
   * type's.
   *
   * @throws Forbidden `agent_not_allowed` for an agent
   * @throws Validation `preferences_invalid`
   */
  async updatePreferences(
    actor: Actor,
    items: readonly { readonly type: string; readonly inApp: boolean; readonly email: boolean }[],
  ): Promise<readonly NotificationPreference[]> {
    assertWebActor(actor);
    const changes = parsePreferences(items);
    const { unitOfWork, notifications, clock, logger } = this.#deps;
    const saved = await unitOfWork.run(async () => {
      await notifications.savePreferences(actor.userId, changes, clock.now());
      return notifications.preferences(actor.userId);
    });
    logger.info({ types: changes.map(({ type }) => type) }, 'notification preferences changed');
    return preferencesFrom(saved);
  }

  async #notify(
    event: DomainEvent,
    notice: Extract<Notice, { kind: 'notify' }>,
  ): Promise<Delivery> {
    const { projects, memberships, users } = this.#deps;
    const project = await projects.get(notice.projectId);
    if (project === null) return NOTHING;
    const resolved = await this.#resolve(
      notice.projectId,
      notice.recipients,
      await memberships.list(notice.projectId),
    );
    // Nobody hears about what they did themselves, through their own Claude Code included. What
    // Troupe did on their behalf, such as reminding them of release day (#52), isn't their doing.
    const self = event.via === 'system' ? null : event.actorId;
    const userIds = [...new Set(resolved.userIds)].filter((userId) => userId !== self);
    if (userIds.length === 0) return NOTHING;
    const people = new Map(
      (await users.getMany([...userIds, event.actorId])).map((user) => [user.id, user]),
    );
    let notified = 0;
    let emailed = 0;
    for (const userId of userIds) {
      const person = people.get(userId);
      if (person === undefined || person.deletedAt !== null) continue;
      const outcome = await this.#tell(event, notice, person, {
        actor: people.get(event.actorId) ?? null,
        via: event.via,
        project,
        invitation: resolved.invitation,
        application: resolved.application,
      });
      if (outcome === 'duplicate') continue;
      if (outcome.notified) notified += 1;
      if (outcome.emailed) emailed += 1;
    }
    return { notified, emailed, forgotten: 0 };
  }

  /**
   * Who the recipients are now: members still in the project, the invitee of an invitation still
   * waiting for them, the members yet to accept a proposal still open, the owners while an
   * application waits for them, and an applicant while their application stays declined, or
   * stays accepted with them in the project (#94).
   */
  async #resolve(
    projectId: string,
    recipients: Recipients,
    members: readonly MemberListing[],
  ): Promise<Resolved> {
    const memberIds = members.map(({ user }) => user.id);
    switch (recipients.kind) {
      case 'users':
        return {
          ...NOBODY,
          userIds: recipients.userIds.filter((id) => memberIds.includes(id)),
        };
      case 'owners': {
        const invitation = await this.#deps.invitations.get(recipients.invitationId);
        if (invitation?.status !== 'suggested') return NOBODY;
        return { ...NOBODY, userIds: ownerIds(members), invitation };
      }
      case 'awaiting_acceptance': {
        const proposal = await this.#deps.terms.get(projectId, recipients.version);
        if (proposal === null || proposal.status !== 'open') return NOBODY;
        const accepted = new Set(proposal.acceptances.map(({ userId }) => userId));
        return { ...NOBODY, userIds: memberIds.filter((id) => !accepted.has(id)) };
      }
      case 'invitee': {
        const invitation = await this.#deps.invitations.get(recipients.invitationId);
        if (invitation?.status !== 'pending' || invitation.inviteeUserId === null) return NOBODY;
        return { ...NOBODY, userIds: [invitation.inviteeUserId], invitation };
      }
      case 'reviewers': {
        const application = await this.#deps.applications.get(recipients.applicationId);
        if (application?.projectId !== projectId || application.status !== 'open') return NOBODY;
        return { ...NOBODY, userIds: ownerIds(members), application };
      }
      case 'project_owners':
        return { ...NOBODY, userIds: ownerIds(members) };
      case 'project_members':
        return { ...NOBODY, userIds: workingIds(members) };
      case 'cancel_awaiting': {
        const request = await this.#deps.cancelRequests.get(projectId, recipients.requestId);
        if (request?.status !== 'open') return NOBODY;
        return { ...NOBODY, userIds: awaiting(request, workingIds(members)) };
      }
      case 'applicant': {
        const application = await this.#deps.applications.get(recipients.applicationId);
        if (application?.projectId !== projectId || application.status !== recipients.status) {
          return NOBODY;
        }
        // Someone accepted who has left since is no longer told about the project.
        if (recipients.status === 'accepted' && !memberIds.includes(application.applicantId)) {
          return NOBODY;
        }
        return { ...NOBODY, userIds: [application.applicantId], application };
      }
    }
  }

  /** Notifies one person as they chose: in the app, by email, both or neither. */
  async #tell(
    event: DomainEvent,
    notice: Extract<Notice, { kind: 'notify' }>,
    person: User,
    context: EmailContext,
  ): Promise<'duplicate' | { notified: boolean; emailed: boolean }> {
    const { notifications, events, ids } = this.#deps;
    const { content, projectId } = notice;
    const setting = settingFor(await notifications.preferences(person.id), content.type);
    let notified = false;
    if (setting.inApp) {
      const notification: Notification = {
        id: ids.next(),
        userId: person.id,
        eventId: event.id,
        projectId,
        actorId: event.actorId,
        via: event.via,
        createdAt: event.occurredAt,
        readAt: null,
        ...content,
      };
      // Its person has it already: the event was delivered before, and emailed then.
      if (!(await notifications.insert(notification))) return 'duplicate';
      await events.record({
        type: NOTIFICATION_CREATED,
        // Outside any project, so it reaches its person's own streams and no feed.
        projectId: null,
        actor: systemActor(person.id),
        audience: { kind: 'users', userIds: [person.id] },
        payload: { notificationId: notification.id, notificationType: content.type, projectId },
      });
      notified = true;
    }
    const emailed = setting.email && (await this.#email(person, content, context));
    return { notified, emailed };
  }

  /** Emails one person about a notification, at their verified address only. */
  async #email(
    person: User,
    content: NotificationContent,
    { actor, via, project, invitation, application }: EmailContext,
  ): Promise<boolean> {
    if (person.email === null || !person.emailVerified) return false;
    const { email, users, webUrl } = this.#deps;
    const to = person.email;
    const common = {
      actorName: actor?.displayName ?? 'Someone',
      projectTitle: project.title,
      url: `${webUrl}/notifications`,
      settingsUrl: `${webUrl}/settings/notifications`,
    };
    switch (content.type) {
      case 'invitation_received': {
        // Found through the invitation, so it is there; the invitation email links to the app.
        if (invitation === null) return false;
        const data = {
          inviterName: common.actorName,
          projectTitle: project.title,
          url: `${webUrl}/invitations`,
          openUntil: invitation.expiresAt.toISOString().slice(0, 10),
        };
        return (await email.queue({ to, template: invitationEmail, data })).queued;
      }
      case 'invitation_suggested': {
        const inviteeId = invitation?.inviteeUserId ?? null;
        const invitee = inviteeId === null ? null : await users.get(inviteeId);
        const data = { ...common, inviteeName: invitee?.displayName ?? null };
        return (await email.queue({ to, template: suggestionEmail, data })).queued;
      }
      case 'mentioned': {
        const data = { ...common, place: content.data.channelKind };
        return (await email.queue({ to, template: mentionEmail, data })).queued;
      }
      case 'task_assigned': {
        const { title: taskTitle, itemText } = content.data;
        const data = { ...common, taskTitle, itemText };
        return (await email.queue({ to, template: assignmentEmail, data })).queued;
      }
      case 'terms_waiting': {
        const data = { ...common, version: content.data.version };
        return (await email.queue({ to, template: termsWaitingEmail, data })).queued;
      }
      case 'application_received': {
        const data = { ...common, roleTitle: content.data.roleTitle };
        return (await email.queue({ to, template: applicationReceivedEmail, data })).queued;
      }
      case 'application_declined': {
        // Found through the application, so it is there. Its message stays in the app.
        const data = {
          projectTitle: project.title,
          roleTitle: content.data.roleTitle,
          withMessage: (application?.declineMessage ?? null) !== null,
          url: common.url,
          settingsUrl: common.settingsUrl,
        };
        return (await email.queue({ to, template: applicationDeclinedEmail, data })).queued;
      }
      case 'application_accepted': {
        const data = { ...common, roleTitle: content.data.roleTitle };
        return (await email.queue({ to, template: applicationAcceptedEmail, data })).queued;
      }
      case 'release_day': {
        const data = {
          projectTitle: project.title,
          releaseDate: content.data.releaseDate,
          url: common.url,
          settingsUrl: common.settingsUrl,
        };
        return (await email.queue({ to, template: releaseDayEmail, data })).queued;
      }
      case 'submission_approved': {
        const data = { ...common, taskTitle: content.data.title };
        return (await email.queue({ to, template: submissionApprovedEmail, data })).queued;
      }
      case 'changes_requested': {
        const data = { ...common, taskTitle: content.data.title };
        return (await email.queue({ to, template: changesRequestedEmail, data })).queued;
      }
      case 'reconciliation_mismatch': {
        const data = { ...common, mismatches: content.data.mismatches };
        return (await email.queue({ to, template: reconciliationMismatchEmail, data })).queued;
      }
      case 'payout_account_needed': {
        const data = { ...common, url: payoutSettingsUrl(webUrl) };
        return (await email.queue({ to, template: payoutAccountNeededEmail, data })).queued;
      }
      case 'campaign_ended': {
        const data = { ...common, outcome: content.data.outcome };
        return (await email.queue({ to, template: campaignEndedEmail, data })).queued;
      }
      case 'cancel_requested':
        return (await email.queue({ to, template: cancelRequestedEmail, data: common })).queued;
      case 'project_cancelled': {
        const data = { ...common, by: content.data.by };
        return (await email.queue({ to, template: projectCancelledEmail, data })).queued;
      }
      case 'ship_by_warning': {
        const data = { ...common, shipBy: content.data.shipBy, cancelOn: content.data.cancelOn };
        return (await email.queue({ to, template: shipByWarningEmail, data })).queued;
      }
      case 'contribution_requested':
      case 'contribution_reminder': {
        const { purpose, amountCents, currency, payBy } = content.data;
        const data = {
          ...common,
          url: `${webUrl}/contributions`,
          purpose,
          amount: formatMoney(amountCents, currency),
          payBy,
          remindedBy: content.type === 'contribution_reminder' ? senderOf(actor, via) : null,
        };
        const template =
          content.type === 'contribution_requested'
            ? contributionRequestedEmail
            : contributionReminderEmail;
        return (await email.queue({ to, template, data })).queued;
      }
      case 'cost_release_held': {
        const { purpose, amountCents, currency, holdUntil } = content.data;
        const data = {
          ...common,
          url: payoutSettingsUrl(webUrl),
          purpose,
          amount: formatMoney(amountCents, currency),
          holdUntil,
        };
        return (await email.queue({ to, template: costReleaseHeldEmail, data })).queued;
      }
      case 'cost_receipt_overdue': {
        const { purpose, buyerId } = content.data;
        const buyer = buyerId === person.id ? null : await users.get(buyerId);
        const data = {
          ...common,
          purpose,
          buyerName: buyerId === person.id ? null : (buyer?.displayName ?? 'Its buyer'),
        };
        return (await email.queue({ to, template: costReceiptOverdueEmail, data })).queued;
      }
      case 'payout_proposed': {
        const { number, statementVersion, heldCents, currency, payoutId } = content.data;
        const data = {
          ...common,
          url: `${webUrl}/projects/${project.id}/payouts/${payoutId}`,
          number,
          statementVersion,
          held: formatMoney(heldCents, currency),
        };
        return (await email.queue({ to, template: payoutProposedEmail, data })).queued;
      }
      case 'payout_held': {
        const { amountCents, currency } = content.data;
        const data = {
          ...common,
          url: payoutSettingsUrl(webUrl),
          amount: formatMoney(amountCents, currency),
        };
        return (await email.queue({ to, template: payoutHeldEmail, data })).queued;
      }
      case 'settle_up_due': {
        const data = {
          projectTitle: project.title,
          label: content.data.label,
          month: monthInWords(content.data.month),
          url: `${webUrl}/projects/${project.id}/settle-ups`,
          settingsUrl: common.settingsUrl,
        };
        return (await email.queue({ to, template: settleUpDueEmail, data })).queued;
      }
    }
  }

  async #views(rows: readonly Notification[]): Promise<NotificationView[]> {
    const { users, projects } = this.#deps;
    const [people, titled] = await Promise.all([
      users.getMany(rows.map(({ actorId }) => actorId)),
      projects.getMany(rows.flatMap(({ projectId }) => (projectId === null ? [] : [projectId]))),
    ]);
    const personById = new Map(people.map((user) => [user.id, user]));
    const projectById = new Map(titled.map(({ id, title }) => [id, { id, title }]));
    return rows.map((notification) => ({
      notification,
      actor: shownActor(notification, personById.get(notification.actorId) ?? null),
      project:
        notification.projectId === null ? null : (projectById.get(notification.projectId) ?? null),
    }));
  }
}

interface EmailContext {
  readonly actor: User | null;
  /** How the event's actor acted: `system` when Troupe acted on its own. */
  readonly via: EventChannel;
  readonly project: Project;
  /** The invitation an invitation notification is about. */
  readonly invitation: Invitation | null;
  /** The application an application notification is about. */
  readonly application: Application | null;
}

/**
 * Who a notification shows as having done what it is about. An application's never show more of a
 * person than the other side may see: owners see the applicant there by name only, since the
 * application shows them in full only while it is open, and an applicant is told the project
 * declined them, not which owner did.
 */
function shownActor(notification: Notification, actor: User | null): User | null {
  if (actor === null) return null;
  switch (notification.type) {
    case 'application_received':
      return { ...actor, handle: null, avatarUrl: null };
    case 'application_declined':
      return null;
    // Troupe reminds them (#52), on no one's behalf.
    case 'release_day':
      return null;
    // Troupe compared the ledger with Stripe (#39), daily or because an owner asked.
    case 'reconciliation_mismatch':
      return null;
    // Troupe reminds them that the terms pay them (#37).
    case 'payout_account_needed':
      return null;
    // Troupe ends it at its deadline (#98); an owner cancels it.
    case 'campaign_ended':
      return notification.data.outcome === 'cancelled' ? actor : null;
    // Everyone who works in it cancels it, the last to approve last; or Troupe, by the rule (#99).
    case 'project_cancelled':
      return notification.data.by === 'members' ? actor : null;
    // Troupe warns them (#99).
    case 'ship_by_warning':
      return null;
    // Troupe asks them for their share of a cost (#43), on no one's behalf. Troupe reminds them
    // too, or a member does, by hand or through their Claude Code (#45).
    case 'contribution_requested':
      return null;
    case 'contribution_reminder':
      return notification.via === 'system' ? null : actor;
    // Troupe holds a cost's money for its buyer, and tells everyone a receipt is overdue (#44).
    case 'cost_release_held':
    case 'cost_receipt_overdue':
      return null;
    // An owner proposes a payout; Troupe does as the project is completed, and restates one when
    // what it holds changes (#40).
    case 'payout_proposed':
      return notification.via === 'system' ? null : actor;
    // Troupe holds a transfer for its member (#40), and reminds receivers to settle up (#100).
    case 'payout_held':
    case 'settle_up_due':
      return null;
    // They are in the project now, where they see who is.
    case 'application_accepted':
    case 'invitation_received':
    case 'invitation_suggested':
    case 'mentioned':
    case 'task_assigned':
    case 'terms_waiting':
    case 'submission_approved':
    case 'changes_requested':
    case 'cancel_requested':
      return actor;
  }
}

/**
 * Who sent a reminder, as its email names them (#45): a member, or their Claude Code. Null for
 * Troupe's own reminders, which name nobody.
 */
function senderOf(actor: User | null, via: EventChannel): string | null {
  if (actor === null || via === 'system') return null;
  return via === 'claude_code' ? `${actor.displayName}'s Claude Code` : actor.displayName;
}

/** The project's owners among its members. */
function ownerIds(members: readonly MemberListing[]): string[] {
  return members.filter(({ membership }) => membership.role === 'owner').map(({ user }) => user.id);
}

/** Everyone who works in the project: its owners and members, not those still joining (#94). */
function workingIds(members: readonly MemberListing[]): string[] {
  return members
    .filter(({ membership }) => membership.role !== 'joining')
    .map(({ user }) => user.id);
}
