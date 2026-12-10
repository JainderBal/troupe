import { CHANNEL_KINDS, type ChannelKind } from './chat.js';
import { Validation } from './errors.js';
import { type DomainEvent, type EventChannel, InvalidEvent } from './events.js';
import { isUuid } from './ids.js';
import { type Currency, isCurrency } from './money.js';

/**
 * Notifications (#25): what someone should know about, kept for them alone. The notification
 * consumer turns events into notifications. Each person chooses, type by type, whether a type
 * shows in the app and whether it is emailed. Nobody is notified about what they did themselves,
 * through their own Claude Code included.
 */
export const NOTIFICATION_TYPES = [
  /** An owner invited you to a project, by your handle. */
  'invitation_received',
  /** To owners: a member suggested someone to invite. */
  'invitation_suggested',
  /** Someone mentioned you in a message. */
  'mentioned',
  /** Someone gave you a task, or an item of an ops task's checklist. */
  'task_assigned',
  /** Terms were proposed, and wait for you to accept them. */
  'terms_waiting',
  /** To owners: someone applied for one of the project's roles (#93). */
  'application_received',
  /** To the applicant: the owners declined their application (#93). */
  'application_declined',
  /** To the applicant: the owners accepted them, so they are joining the project (#94). */
  'application_accepted',
  /** It's release day, and you haven't marked your part as posted (#52). */
  'release_day',
  /** To its submitter: the owners approved the work they handed in (#34). */
  'submission_approved',
  /** To its submitter: an owner asked for changes to the work they handed in (#34). */
  'changes_requested',
  /** To owners: comparing the ledger with Stripe found differences it couldn't fix (#39). */
  'reconciliation_mismatch',
  /** To a member whom the terms pay: their payout account isn't ready to be paid (#37). */
  'payout_account_needed',
  /** To everyone who works in the project: its campaign was funded, failed or cancelled (#98). */
  'campaign_ended',
  /** To everyone who works in the project and hasn't approved: an owner asked to cancel it (#99). */
  'cancel_requested',
  /** To everyone who works in the project: it was cancelled, and its backers refunded (#99). */
  'project_cancelled',
  /** To everyone who works in the project: Troupe cancels it unless it ships by a date (#99). */
  'ship_by_warning',
  /** To a member with a share of a cost everyone approved: Troupe asks them to pay it (#43). */
  'contribution_requested',
  /** To a member whose share of a cost is unpaid: once a day, until its deadline (#43). */
  'contribution_reminder',
  /** To a cost's buyer: the money is ready, but their payout account can't receive it yet (#44). */
  'cost_release_held',
  /** To everyone who works in the project: a buyer hasn't shown what they spent (#44). */
  'cost_receipt_overdue',
  /** To everyone who works in the project: a payout's statement waits for their approval (#40). */
  'payout_proposed',
  /** To a member: their transfer waits until their payout account can receive it (#40). */
  'payout_held',
  /** To a settled-up source's receiver: last month waits to be declared (#100). */
  'settle_up_due',
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

/** Notifications are deleted this long after what they are about happened, read or not. */
export const NOTIFICATION_RETENTION_MS = 90 * 24 * 60 * 60_000;

/** About an invitation: one sent to you, or one a member suggested. */
export interface InvitationNoticeData {
  readonly invitationId: string;
}

/** Where a message mentioned you. */
export interface MentionData {
  readonly channelId: string;
  readonly messageId: string;
  readonly channelKind: ChannelKind;
  /** The task whose thread it is, for a task's thread. */
  readonly taskId: string | null;
}

/** What you were given: a task, or one item of its checklist. */
export interface AssignmentData {
  readonly taskId: string;
  /** The task's title when it was given. */
  readonly title: string;
  readonly itemId: string | null;
  /** The item's text when it was given. */
  readonly itemText: string | null;
}

/** The proposal waiting for you. */
export interface TermsWaitingData {
  readonly proposalId: string;
  readonly version: number;
}

/** The application, and the role it is for. */
export interface ApplicationNoticeData {
  readonly applicationId: string;
  readonly roleId: string;
  /** The role's title when it happened. */
  readonly roleTitle: string | null;
}

/** The day everyone releases their part, in the project's time zone (`YYYY-MM-DD`). */
export interface ReleaseDayData {
  readonly releaseDate: string;
}

/** The work handed in, and the revision the owners reviewed. Its review's words stay with it. */
export interface SubmissionNoticeData {
  readonly submissionId: string;
  readonly taskId: string;
  /** The task's title when it was reviewed. */
  readonly title: string;
  readonly revision: number;
}

/** The reconciliation that found differences, and how many. */
export interface ReconciliationNoticeData {
  readonly reconciliationId: string;
  readonly mismatches: number;
}

/** The terms that pay a member whose payout account isn't ready (#37). */
export interface PayoutAccountNoticeData {
  /** The version of the agreement that pays them. */
  readonly agreementVersion: number;
}

/** How a campaign ended (#98). */
export const CAMPAIGN_OUTCOMES = ['funded', 'failed', 'cancelled'] as const;
export type CampaignOutcome = (typeof CAMPAIGN_OUTCOMES)[number];

/** The campaign that ended, and how. */
export interface CampaignEndedData {
  readonly campaignId: string;
  readonly outcome: CampaignOutcome;
}

/** The request to cancel the project (#99) that waits for your decision. */
export interface CancelRequestedData {
  readonly requestId: string;
}

/**
 * Who cancelled a project (#99): everyone who works in it, or Troupe, when it didn't ship within
 * 90 days of its release date.
 */
export const CANCELLED_BY = ['members', 'ship_by_rule'] as const;
export type CancelledBy = (typeof CANCELLED_BY)[number];

/** The project's campaign, whose backers are refunded, and who cancelled it. */
export interface ProjectCancelledData {
  readonly campaignId: string;
  readonly by: CancelledBy;
}

/**
 * The 90-day rule's warning (#99): the date the project ships by, 90 days after its release date,
 * and the day Troupe cancels it unless it ships (both `YYYY-MM-DD`).
 */
export interface ShipByWarningData {
  readonly shipBy: string;
  readonly cancelOn: string;
}

/** A member's share of a cost (#43), which Troupe asks them to pay: never how they would pay. */
export interface ContributionNoticeData {
  readonly costId: string;
  readonly contributionId: string;
  /** What the cost is for. */
  readonly purpose: string;
  readonly amountCents: number;
  readonly currency: Currency;
  /** The cost's deadline, as the project's day (`YYYY-MM-DD`). */
  readonly payBy: string;
}

/**
 * A funded cost whose money waits for its buyer's payout account (#44): how much, and the
 * project's day Troupe cancels it and gives the money back unless the account is ready by then.
 */
export interface CostReleaseHeldData {
  readonly costId: string;
  readonly purpose: string;
  readonly amountCents: number;
  readonly currency: Currency;
  /** `YYYY-MM-DD`. */
  readonly holdUntil: string;
}

/** A released cost whose buyer hasn't shown what they spent (#44). */
export interface CostReceiptOverdueData {
  readonly costId: string;
  readonly purpose: string;
  readonly buyerId: string;
}

/** A payout's statement, at the version that waits for everyone's approval (#40). */
export interface PayoutProposedData {
  readonly payoutId: string;
  readonly number: number;
  readonly statementVersion: number;
  readonly heldCents: number;
  readonly currency: Currency;
}

/**
 * A settled-up source whose month its receiver hasn't declared (#100): its key and label, as the
 * terms in force name it, and the month.
 */
export interface SettleUpDueData {
  readonly sourceKey: string;
  readonly label: string;
  /** `YYYY-MM`. */
  readonly month: string;
}

/** A member's transfer, held until their payout account can receive it (#40). */
export interface PayoutHeldData {
  readonly payoutId: string;
  readonly transferId: string;
  readonly amountCents: number;
  readonly currency: Currency;
}

/** The ids and small facts each type keeps: never a message's words, or anything secret. */
export interface NotificationDataByType {
  readonly invitation_received: InvitationNoticeData;
  readonly invitation_suggested: InvitationNoticeData;
  readonly mentioned: MentionData;
  readonly task_assigned: AssignmentData;
  readonly terms_waiting: TermsWaitingData;
  readonly application_received: ApplicationNoticeData;
  readonly application_declined: ApplicationNoticeData;
  readonly application_accepted: ApplicationNoticeData;
  readonly release_day: ReleaseDayData;
  readonly submission_approved: SubmissionNoticeData;
  readonly changes_requested: SubmissionNoticeData;
  readonly reconciliation_mismatch: ReconciliationNoticeData;
  readonly payout_account_needed: PayoutAccountNoticeData;
  readonly campaign_ended: CampaignEndedData;
  readonly cancel_requested: CancelRequestedData;
  readonly project_cancelled: ProjectCancelledData;
  readonly ship_by_warning: ShipByWarningData;
  readonly contribution_requested: ContributionNoticeData;
  readonly contribution_reminder: ContributionNoticeData;
  readonly cost_release_held: CostReleaseHeldData;
  readonly cost_receipt_overdue: CostReceiptOverdueData;
  readonly payout_proposed: PayoutProposedData;
  readonly payout_held: PayoutHeldData;
  readonly settle_up_due: SettleUpDueData;
}

/** A type with its data. */
export type NotificationContent = {
  readonly [T in NotificationType]: { readonly type: T; readonly data: NotificationDataByType[T] };
}[NotificationType];

/** One notification, for one person, from one event. */
export type Notification = NotificationContent & {
  readonly id: string;
  /** Whom it is for. */
  readonly userId: string;
  /** The event it came from. A person has at most one notification per event. */
  readonly eventId: string;
  readonly projectId: string | null;
  /** Who caused it, and how. */
  readonly actorId: string;
  readonly via: EventChannel;
  /** When what it is about happened. */
  readonly createdAt: Date;
  readonly readAt: Date | null;
};

/** Who an event's notification is for, before Troupe checks who may still have it. */
export type Recipients =
  /** These people: the members a message mentions, a task's new assignee. */
  | { readonly kind: 'users'; readonly userIds: readonly string[] }
  /** The person an invitation was sent to, if it was sent to someone with an account. */
  | { readonly kind: 'invitee'; readonly invitationId: string }
  /** The project's owners, while a member's suggestion waits for one of them to send it. */
  | { readonly kind: 'owners'; readonly invitationId: string }
  /** The members yet to accept a proposal, while it is open. */
  | { readonly kind: 'awaiting_acceptance'; readonly version: number }
  /** The project's owners, while an application to it waits for them to decide. */
  | { readonly kind: 'reviewers'; readonly applicationId: string }
  /** The project's owners. */
  | { readonly kind: 'project_owners' }
  /** Everyone who works in the project, owners included, but not those still joining (#94). */
  | { readonly kind: 'project_members' }
  /** Who works in the project and hasn't approved its request to cancel it, while it is open. */
  | { readonly kind: 'cancel_awaiting'; readonly requestId: string }
  /**
   * Who applied, while their application stays as the event left it: declined, when they are no
   * member, or accepted, while they are in the project.
   */
  | {
      readonly kind: 'applicant';
      readonly applicationId: string;
      readonly status: 'accepted' | 'declined';
    };

/** What an event asks of the notification center. */
export type Notice =
  | {
      readonly kind: 'notify';
      readonly projectId: string;
      readonly content: NotificationContent;
      readonly recipients: Recipients;
    }
  /** A member left or was removed: what they were told about the project goes with them. */
  | { readonly kind: 'forget_member'; readonly projectId: string; readonly userId: string }
  /** An account was deleted: its notifications and preferences go. */
  | { readonly kind: 'forget_user'; readonly userId: string };

/** The events the notification consumer takes. Every other event never notifies anyone. */
export const NOTIFYING_EVENT_TYPES = [
  'invitation.sent',
  'invitation.suggested',
  'message.posted',
  'message.edited',
  'task.created',
  'task.updated',
  'checklist.item_added',
  'checklist.item_changed',
  'terms.proposed',
  'application.submitted',
  'application.declined',
  'application.accepted',
  'release.reminded',
  'submission.approved',
  'submission.changes_requested',
  'reconciliation.completed',
  'payout_account.needed',
  'campaign.funded',
  'campaign.failed',
  'campaign.cancelled',
  'project.cancel_requested',
  'project.cancelled',
  'project.ship_by_warned',
  'contribution.requested',
  'contribution.reminded',
  'cost.release_held',
  'cost.receipt_overdue',
  'payout.proposed',
  'payout.restated',
  'transfer.held',
  'transfer.still_held',
  'settle_up.reminded',
  'member.left',
  'user.deleted',
] as const;

/** The event that tells a person's own streams about a new notification of theirs. */
export const NOTIFICATION_CREATED = 'notification.created';

function malformed(event: DomainEvent, key: string): InvalidEvent {
  return new InvalidEvent(`Event ${event.type} ${event.id} has no valid "${key}" in its payload.`);
}

function idAt(event: DomainEvent, key: string): string {
  const value = event.payload[key];
  if (typeof value !== 'string' || !isUuid(value)) throw malformed(event, key);
  return value;
}

function optionalIdAt(event: DomainEvent, key: string): string | null {
  return event.payload[key] === null ? null : idAt(event, key);
}

function idsAt(event: DomainEvent, key: string): string[] {
  const value = event.payload[key];
  if (!Array.isArray(value) || !value.every((id) => typeof id === 'string' && isUuid(id))) {
    throw malformed(event, key);
  }
  return value as string[];
}

function textAt(event: DomainEvent, key: string): string {
  const value = event.payload[key];
  if (typeof value !== 'string') throw malformed(event, key);
  return value;
}

function optionalTextAt(event: DomainEvent, key: string): string | null {
  return event.payload[key] === null ? null : textAt(event, key);
}

function applicationData(event: DomainEvent): ApplicationNoticeData {
  return {
    applicationId: idAt(event, 'applicationId'),
    roleId: idAt(event, 'roleId'),
    roleTitle: optionalTextAt(event, 'roleTitle'),
  };
}

function countAt(event: DomainEvent, key: string): number {
  const value = event.payload[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw malformed(event, key);
  }
  return value;
}

function versionAt(event: DomainEvent, key: string): number {
  const value = event.payload[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw malformed(event, key);
  }
  return value;
}

/** Whether an update event says its `assigneeId` changed. */
function assigneeChanged(event: DomainEvent): boolean {
  const fields = event.payload.fields;
  if (!Array.isArray(fields)) throw malformed(event, 'fields');
  return fields.includes('assigneeId');
}

function dayAt(event: DomainEvent, key: string): string {
  const value = event.payload[key];
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw malformed(event, key);
  return value;
}

function monthAt(event: DomainEvent, key: string): string {
  const value = event.payload[key];
  if (typeof value !== 'string' || !/^\d{4}-\d{2}$/.test(value)) throw malformed(event, key);
  return value;
}

function currencyAt(event: DomainEvent, key: string): Currency {
  const value = event.payload[key];
  if (typeof value !== 'string' || !isCurrency(value)) throw malformed(event, key);
  return value;
}

function contributionData(event: DomainEvent): ContributionNoticeData {
  return {
    costId: idAt(event, 'costId'),
    contributionId: idAt(event, 'contributionId'),
    purpose: textAt(event, 'purpose'),
    amountCents: countAt(event, 'amountCents'),
    currency: currencyAt(event, 'currency'),
    payBy: dayAt(event, 'payBy'),
  };
}

function projectOf(event: DomainEvent): string {
  if (event.projectId === null) throw new InvalidEvent(`Event ${event.type} has no project.`);
  return event.projectId;
}

function notify(event: DomainEvent, content: NotificationContent, recipients: Recipients): Notice {
  return { kind: 'notify', projectId: projectOf(event), content, recipients };
}

function mention(event: DomainEvent, userIds: readonly string[]): Notice | null {
  if (userIds.length === 0) return null;
  const channelKind = event.payload.kind;
  if (!(CHANNEL_KINDS as readonly unknown[]).includes(channelKind)) throw malformed(event, 'kind');
  const data: MentionData = {
    channelId: idAt(event, 'channelId'),
    messageId: idAt(event, 'messageId'),
    channelKind: channelKind as ChannelKind,
    taskId: optionalIdAt(event, 'taskId'),
  };
  return notify(event, { type: 'mentioned', data }, { kind: 'users', userIds });
}

/** A task or checklist item given to someone, or null when it was given to nobody. */
function assignment(event: DomainEvent, item: boolean): Notice | null {
  const assigneeId = optionalIdAt(event, 'assigneeId');
  if (assigneeId === null) return null;
  const data: AssignmentData = {
    taskId: idAt(event, 'taskId'),
    title: textAt(event, 'title'),
    itemId: item ? idAt(event, 'itemId') : null,
    itemText: item ? textAt(event, 'text') : null,
  };
  return notify(event, { type: 'task_assigned', data }, { kind: 'users', userIds: [assigneeId] });
}

/**
 * What an event asks of the notification center, or null when it asks nothing: a message that
 * mentions nobody, a task given to nobody, a type that never notifies.
 *
 * @throws InvalidEvent when a notifying event lacks what its type always carries: a bug
 */
export function noticeOf(event: DomainEvent): Notice | null {
  switch (event.type) {
    case 'invitation.sent': {
      const invitationId = idAt(event, 'invitationId');
      return notify(
        event,
        { type: 'invitation_received', data: { invitationId } },
        { kind: 'invitee', invitationId },
      );
    }
    case 'invitation.suggested': {
      const invitationId = idAt(event, 'invitationId');
      return notify(
        event,
        { type: 'invitation_suggested', data: { invitationId } },
        { kind: 'owners', invitationId },
      );
    }
    case 'message.posted':
      return mention(event, idsAt(event, 'mentions'));
    case 'message.edited':
      return mention(event, idsAt(event, 'newMentions'));
    case 'task.created':
      return assignment(event, false);
    case 'checklist.item_added':
      return assignment(event, true);
    case 'task.updated':
      return assigneeChanged(event) ? assignment(event, false) : null;
    case 'checklist.item_changed':
      return assigneeChanged(event) ? assignment(event, true) : null;
    case 'terms.proposed': {
      const version = versionAt(event, 'version');
      return notify(
        event,
        { type: 'terms_waiting', data: { proposalId: idAt(event, 'proposalId'), version } },
        { kind: 'awaiting_acceptance', version },
      );
    }
    case 'application.submitted': {
      const data = applicationData(event);
      return notify(
        event,
        { type: 'application_received', data },
        { kind: 'reviewers', applicationId: data.applicationId },
      );
    }
    case 'application.declined': {
      const data = applicationData(event);
      return notify(
        event,
        { type: 'application_declined', data },
        { kind: 'applicant', applicationId: data.applicationId, status: 'declined' },
      );
    }
    case 'application.accepted': {
      const data = applicationData(event);
      return notify(
        event,
        { type: 'application_accepted', data },
        { kind: 'applicant', applicationId: data.applicationId, status: 'accepted' },
      );
    }
    case 'release.reminded':
      return notify(
        event,
        { type: 'release_day', data: { releaseDate: dayAt(event, 'releaseDate') } },
        { kind: 'users', userIds: [idAt(event, 'userId')] },
      );
    case 'submission.approved':
    case 'submission.changes_requested': {
      const data: SubmissionNoticeData = {
        submissionId: idAt(event, 'submissionId'),
        taskId: idAt(event, 'taskId'),
        title: textAt(event, 'title'),
        revision: versionAt(event, 'revision'),
      };
      return notify(
        event,
        event.type === 'submission.approved'
          ? { type: 'submission_approved', data }
          : { type: 'changes_requested', data },
        { kind: 'users', userIds: [idAt(event, 'submittedBy')] },
      );
    }
    case 'reconciliation.completed': {
      const mismatches = countAt(event, 'mismatches');
      if (mismatches === 0) return null;
      return notify(
        event,
        {
          type: 'reconciliation_mismatch',
          data: { reconciliationId: idAt(event, 'reconciliationId'), mismatches },
        },
        { kind: 'project_owners' },
      );
    }
    case 'payout_account.needed':
      return notify(
        event,
        {
          type: 'payout_account_needed',
          data: { agreementVersion: versionAt(event, 'agreementVersion') },
        },
        { kind: 'users', userIds: idsAt(event, 'userIds') },
      );
    case 'campaign.funded':
    case 'campaign.failed':
    case 'campaign.cancelled': {
      const outcome: CampaignOutcome =
        event.type === 'campaign.funded'
          ? 'funded'
          : event.type === 'campaign.failed'
            ? 'failed'
            : 'cancelled';
      return notify(
        event,
        { type: 'campaign_ended', data: { campaignId: idAt(event, 'campaignId'), outcome } },
        { kind: 'project_members' },
      );
    }
    case 'project.cancel_requested': {
      const requestId = idAt(event, 'requestId');
      return notify(
        event,
        { type: 'cancel_requested', data: { requestId } },
        { kind: 'cancel_awaiting', requestId },
      );
    }
    case 'project.cancelled': {
      const by = event.payload.by;
      if (!(CANCELLED_BY as readonly unknown[]).includes(by)) throw malformed(event, 'by');
      return notify(
        event,
        {
          type: 'project_cancelled',
          data: { campaignId: idAt(event, 'campaignId'), by: by as CancelledBy },
        },
        { kind: 'project_members' },
      );
    }
    case 'project.ship_by_warned':
      return notify(
        event,
        {
          type: 'ship_by_warning',
          data: { shipBy: dayAt(event, 'shipBy'), cancelOn: dayAt(event, 'cancelOn') },
        },
        { kind: 'project_members' },
      );
    case 'contribution.requested':
    case 'contribution.reminded':
      return notify(
        event,
        {
          type:
            event.type === 'contribution.requested'
              ? 'contribution_requested'
              : 'contribution_reminder',
          data: contributionData(event),
        },
        { kind: 'users', userIds: [idAt(event, 'userId')] },
      );
    case 'cost.release_held':
      return notify(
        event,
        {
          type: 'cost_release_held',
          data: {
            costId: idAt(event, 'costId'),
            purpose: textAt(event, 'purpose'),
            amountCents: countAt(event, 'amountCents'),
            currency: currencyAt(event, 'currency'),
            holdUntil: dayAt(event, 'holdUntil'),
          },
        },
        { kind: 'users', userIds: [idAt(event, 'buyerId')] },
      );
    case 'cost.receipt_overdue':
      return notify(
        event,
        {
          type: 'cost_receipt_overdue',
          data: {
            costId: idAt(event, 'costId'),
            purpose: textAt(event, 'purpose'),
            buyerId: idAt(event, 'buyerId'),
          },
        },
        { kind: 'project_members' },
      );
    case 'payout.proposed':
    case 'payout.restated':
      return notify(
        event,
        {
          type: 'payout_proposed',
          data: {
            payoutId: idAt(event, 'payoutId'),
            number: countAt(event, 'number'),
            statementVersion: countAt(event, 'statementVersion'),
            heldCents: countAt(event, 'heldCents'),
            currency: currencyAt(event, 'currency'),
          },
        },
        { kind: 'project_members' },
      );
    case 'transfer.held':
    case 'transfer.still_held':
      return notify(
        event,
        {
          type: 'payout_held',
          data: {
            payoutId: idAt(event, 'payoutId'),
            transferId: idAt(event, 'transferId'),
            amountCents: countAt(event, 'amountCents'),
            currency: currencyAt(event, 'currency'),
          },
        },
        { kind: 'users', userIds: [idAt(event, 'userId')] },
      );
    case 'settle_up.reminded':
      return notify(
        event,
        {
          type: 'settle_up_due',
          data: {
            sourceKey: textAt(event, 'sourceKey'),
            label: textAt(event, 'label'),
            month: monthAt(event, 'month'),
          },
        },
        { kind: 'users', userIds: [idAt(event, 'userId')] },
      );
    case 'member.left':
      return { kind: 'forget_member', projectId: projectOf(event), userId: idAt(event, 'userId') };
    case 'user.deleted':
      return { kind: 'forget_user', userId: idAt(event, 'userId') };
    default:
      return null;
  }
}

/** Whether a type shows in the app, and whether it is emailed. */
export interface NotificationSetting {
  readonly inApp: boolean;
  readonly email: boolean;
}

/** A person's choice for one type. */
export interface NotificationPreference extends NotificationSetting {
  readonly type: NotificationType;
}

/** Every type shows in the app and is emailed until its person turns that off. */
export const DEFAULT_SETTING: NotificationSetting = { inApp: true, email: true };

/** A person's choice for every type, in `NOTIFICATION_TYPES` order: what they saved, or the default. */
export function preferencesFrom(
  saved: readonly NotificationPreference[],
): readonly NotificationPreference[] {
  const byType = new Map(saved.map((preference) => [preference.type, preference]));
  return NOTIFICATION_TYPES.map((type) => {
    const { inApp, email } = byType.get(type) ?? DEFAULT_SETTING;
    return { type, inApp, email };
  });
}

/** What a person chose for one type. */
export function settingFor(
  saved: readonly NotificationPreference[],
  type: NotificationType,
): NotificationSetting {
  const { inApp, email } = saved.find((preference) => preference.type === type) ?? DEFAULT_SETTING;
  return { inApp, email };
}

function preferencesInvalid(path: string, code: string, message: string): Validation {
  return new Validation('preferences_invalid', message, [{ path, code, message }]);
}

/**
 * Checks a change of preferences: at least one type, each known and named once.
 *
 * @throws Validation `preferences_invalid`
 */
export function parsePreferences(
  items: readonly { readonly type: string; readonly inApp: boolean; readonly email: boolean }[],
): NotificationPreference[] {
  if (items.length === 0) {
    throw preferencesInvalid('items', 'preferences_empty', 'Send the type you want to change.');
  }
  const seen = new Set<string>();
  return items.map(({ type, inApp, email }, index) => {
    if (!(NOTIFICATION_TYPES as readonly string[]).includes(type)) {
      throw preferencesInvalid(
        `items.${index}.type`,
        'type_unknown',
        `Use one of: ${NOTIFICATION_TYPES.join(', ')}.`,
      );
    }
    if (seen.has(type)) {
      throw preferencesInvalid(`items.${index}.type`, 'type_repeated', `${type} is there twice.`);
    }
    seen.add(type);
    return { type: type as NotificationType, inApp, email };
  });
}
