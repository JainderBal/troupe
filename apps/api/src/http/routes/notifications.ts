import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import { CHANNEL_KINDS } from '../../domain/chat.js';
import { EVENT_CHANNELS } from '../../domain/events.js';
import { SUPPORTED_CURRENCIES } from '../../domain/money.js';
import {
  CAMPAIGN_OUTCOMES,
  CANCELLED_BY,
  type NotificationContent,
  type NotificationPreference,
  NOTIFICATION_RETENTION_MS,
  NOTIFICATION_TYPES,
} from '../../domain/notifications.js';
import type { NotificationService, NotificationView } from '../../services/notifications.js';
import { actorOf } from '../middleware/authentication.js';
import { PageQuerySchema, problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';
import { PersonSchema, toPerson } from './invitations.js';
import { IsoDate } from './terms.js';

const RETENTION_DAYS = NOTIFICATION_RETENTION_MS / (24 * 60 * 60_000);

const PERSON_ONLY =
  'Yours only, and you only: your Claude Code cannot read or change them (403 ' +
  '`agent_not_allowed`).';

const common = {
  id: z.uuid(),
  project: z
    .object({ id: z.uuid(), title: z.string() })
    .nullable()
    .openapi({ description: 'The project it is about, by its title now.' }),
  actor: PersonSchema.nullable().openapi({
    description: 'Who did it. A deleted account shows as "Deleted user".',
  }),
  via: z.enum(EVENT_CHANNELS).openapi({
    description:
      "How: `web` in the app, `claude_code` through the person's own Claude Code, `system` by " +
      'Troupe.',
  }),
  createdAt: z.iso.datetime().openapi({ description: 'When what it is about happened.' }),
  readAt: z.iso
    .datetime()
    .nullable()
    .openapi({ description: 'When you read it; null while it is unread.' }),
};

const InvitationReceivedSchema = z
  .object({
    ...common,
    type: z.literal('invitation_received'),
    data: z.object({ invitationId: z.uuid() }),
  })
  .openapi('InvitationReceivedNotification', {
    description: 'An owner invited you to the project. Answer it among your invitations.',
  });

const InvitationSuggestedSchema = z
  .object({
    ...common,
    type: z.literal('invitation_suggested'),
    data: z.object({ invitationId: z.uuid() }),
  })
  .openapi('InvitationSuggestedNotification', {
    description:
      "To owners: a member suggested someone to invite. It is among the project's invitations, " +
      'for an owner to send or withdraw.',
  });

const MentionedSchema = z
  .object({
    ...common,
    type: z.literal('mentioned'),
    data: z.object({
      channelId: z.uuid(),
      messageId: z.uuid(),
      channelKind: z.enum(CHANNEL_KINDS),
      taskId: z.uuid().nullable().openapi({ description: "The task, for a task's thread." }),
    }),
  })
  .openapi('MentionedNotification', {
    description:
      'Someone mentioned you in a message, or edited one to mention you. Its words stay in the ' +
      'channel, which shows them, or that it was deleted.',
  });

const TaskAssignedSchema = z
  .object({
    ...common,
    type: z.literal('task_assigned'),
    data: z.object({
      taskId: z.uuid(),
      title: z.string().openapi({ description: "The task's title when you were given it." }),
      itemId: z.uuid().nullable().openapi({
        description: "The checklist item you were given, if it was an item of an ops task's.",
      }),
      itemText: z.string().nullable().openapi({ description: "The item's text then." }),
    }),
  })
  .openapi('TaskAssignedNotification', {
    description: 'Someone gave you a task, or an item of its checklist.',
  });

const TermsWaitingSchema = z
  .object({
    ...common,
    type: z.literal('terms_waiting'),
    data: z.object({ proposalId: z.uuid(), version: z.number().int() }),
  })
  .openapi('TermsWaitingNotification', {
    description: 'Terms were proposed, and wait for you to accept them or propose others.',
  });

const ApplicationNoticeDataSchema = z.object({
  applicationId: z.uuid(),
  roleId: z.uuid(),
  roleTitle: z.string().nullable().openapi({ description: "The role's title then." }),
});

const ApplicationReceivedSchema = z
  .object({
    ...common,
    type: z.literal('application_received'),
    data: ApplicationNoticeDataSchema,
  })
  .openapi('ApplicationReceivedNotification', {
    description:
      "To owners: someone applied for one of the project's roles. The actor is who applied, by " +
      "name only: the application, among the project's, shows them in full while it is open.",
  });

const ApplicationDeclinedSchema = z
  .object({
    ...common,
    type: z.literal('application_declined'),
    data: ApplicationNoticeDataSchema,
  })
  .openapi('ApplicationDeclinedNotification', {
    description:
      "The project's owners declined your application. The actor is null: the project " +
      'decided, and no owner is named. It is among your own applications, with the message ' +
      'they left you, if any.',
  });

const ApplicationAcceptedSchema = z
  .object({
    ...common,
    type: z.literal('application_accepted'),
    data: ApplicationNoticeDataSchema,
  })
  .openapi('ApplicationAcceptedNotification', {
    description:
      "The project's owners accepted your application (#94): you are joining the project. The " +
      'actor is the owner who accepted you. Once the team agrees terms that include you, you ' +
      'see the plan and the work.',
  });

const ReleaseDaySchema = z
  .object({
    ...common,
    type: z.literal('release_day'),
    data: z.object({
      releaseDate: IsoDate.openapi({
        description: "The release date, in the project's time zone.",
      }),
    }),
  })
  .openapi('ReleaseDayNotification', {
    description:
      "It is the project's release day (#52), and you haven't marked your part as posted. The " +
      "actor is null: Troupe reminds you, once, from 9:00 in the project's time zone.",
  });

const SubmissionNoticeDataSchema = z.object({
  submissionId: z.uuid(),
  taskId: z.uuid(),
  title: z.string().openapi({ description: "The task's title when it was reviewed." }),
  revision: z.number().int().openapi({ description: 'The revision reviewed.' }),
});

const SubmissionApprovedSchema = z
  .object({
    ...common,
    type: z.literal('submission_approved'),
    data: SubmissionNoticeDataSchema,
  })
  .openapi('SubmissionApprovedNotification', {
    description:
      'The owners approved the work you handed in (#34): its task is done. The actor is the ' +
      'owner whose approval completed it; Troupe (`via: system`) when the approvals given met ' +
      'the rule once the owners or the review policy changed.',
  });

const ChangesRequestedSchema = z
  .object({
    ...common,
    type: z.literal('changes_requested'),
    data: SubmissionNoticeDataSchema,
  })
  .openapi('ChangesRequestedNotification', {
    description:
      'An owner asked for changes to the work you handed in (#34): its review says which. Hand ' +
      'in a new revision once you have made them.',
  });

const ReconciliationMismatchSchema = z
  .object({
    ...common,
    type: z.literal('reconciliation_mismatch'),
    data: z.object({
      reconciliationId: z.uuid(),
      mismatches: z
        .number()
        .int()
        .openapi({ description: "How many differences it couldn't fix." }),
    }),
  })
  .openapi('ReconciliationMismatchNotification', {
    description:
      "To owners: comparing the project's ledger with Stripe found differences it couldn't fix " +
      '(#39). Its reconciliation lists them. No actor: Troupe compared them, daily or because an ' +
      'owner asked.',
  });

const PayoutAccountNeededSchema = z
  .object({
    ...common,
    type: z.literal('payout_account_needed'),
    data: z.object({
      agreementVersion: z
        .number()
        .int()
        .openapi({ description: 'The version of the agreement that pays you.' }),
    }),
  })
  .openapi('PayoutAccountNeededNotification', {
    description:
      "The terms pay you, but your payout account (#37) isn't ready to be paid: set it up, or " +
      'finish what Stripe asks for. No actor: Troupe reminds you.',
  });

const CampaignEndedSchema = z
  .object({
    ...common,
    type: z.literal('campaign_ended'),
    data: z.object({
      campaignId: z.uuid(),
      outcome: z.enum(CAMPAIGN_OUTCOMES).openapi({
        description:
          '`funded` once what it collected reached the goal, `failed` short of it, or `cancelled` ' +
          'by an owner before its deadline.',
      }),
    }),
  })
  .openapi('CampaignEndedNotification', {
    description:
      'To everyone who works in the project, those still joining aside: its campaign ended (#98). ' +
      'The actor is the owner who cancelled it; none when Troupe ended it at its deadline.',
  });

const CancelRequestedSchema = z
  .object({
    ...common,
    type: z.literal('cancel_requested'),
    data: z.object({
      requestId: z.uuid().openapi({ description: 'The request, as its project shows it.' }),
    }),
  })
  .openapi('CancelRequestedNotification', {
    description:
      'To everyone who works in the project and has not approved, while the request is open: an ' +
      'owner asked to cancel the project and refund its backers (#99). The actor is that owner.',
  });

const ProjectCancelledSchema = z
  .object({
    ...common,
    type: z.literal('project_cancelled'),
    data: z.object({
      campaignId: z.uuid().openapi({ description: 'The campaign whose backers are refunded.' }),
      by: z.enum(CANCELLED_BY).openapi({
        description:
          '`members` when everyone who works in it approved, or `ship_by_rule` when Troupe ' +
          'cancelled it 90 days after its release date.',
      }),
    }),
  })
  .openapi('ProjectCancelledNotification', {
    description:
      'To everyone who works in the project: it was cancelled, and every backer who paid is ' +
      'refunded, less the fee Stripe kept (#99). The actor is the last member to approve; none ' +
      'when Troupe cancelled it.',
  });

const ShipByWarningSchema = z
  .object({
    ...common,
    type: z.literal('ship_by_warning'),
    data: z.object({
      shipBy: IsoDate.openapi({ description: '90 days after the release date.' }),
      cancelOn: IsoDate.openapi({
        description: 'The day Troupe cancels the project and refunds its backers, unless it ships.',
      }),
    }),
  })
  .openapi('ShipByWarningNotification', {
    description:
      'To everyone who works in a funded project, 30 and 7 days before: unless it ships, Troupe ' +
      'cancels it and refunds its backers (#99). Completing the project, or agreeing a later ' +
      'release date, stops it. No actor: Troupe warns them.',
  });

const contributionData = z.object({
  costId: z.uuid(),
  contributionId: z.uuid().openapi({ description: 'Your share, which you pay from the app.' }),
  purpose: z.string().openapi({ description: 'What the cost is for.' }),
  amountCents: z.number().int().openapi({ description: 'Your share, in cents.' }),
  currency: z.enum(SUPPORTED_CURRENCIES),
  payBy: IsoDate.openapi({ description: "The cost's deadline, as the project's day." }),
});

const ContributionRequestedSchema = z
  .object({ ...common, type: z.literal('contribution_requested'), data: contributionData })
  .openapi('ContributionRequestedNotification', {
    description:
      'To a member with a share of a cost everyone approved, but its buyer: Troupe asks them to ' +
      'pay it through Stripe (#43). No actor: Troupe asks them.',
  });

const ContributionReminderSchema = z
  .object({ ...common, type: z.literal('contribution_reminder'), data: contributionData })
  .openapi('ContributionReminderNotification', {
    description:
      "To a member whose share of a cost is still unpaid: once a day in the project's time zone, " +
      'from the day after Troupe asked until its deadline (#43). No actor: Troupe reminds them.',
  });

const CostReleaseHeldSchema = z
  .object({
    ...common,
    type: z.literal('cost_release_held'),
    data: z.object({
      costId: z.uuid(),
      purpose: z.string().openapi({ description: 'What the cost is for.' }),
      amountCents: z.number().int().openapi({
        description:
          "What members paid for it, in cents: the buyer receives it less Stripe's fees.",
      }),
      currency: z.enum(SUPPORTED_CURRENCIES),
      holdUntil: IsoDate.openapi({
        description:
          "The project's day Troupe cancels the cost and gives the money back, unless your " +
          'payout account can receive it by then.',
      }),
    }),
  })
  .openapi('CostReleaseHeldNotification', {
    description:
      "To a cost's buyer, once everyone paid their share: their payout account can't receive the " +
      'money yet, so Troupe holds it (#44). No actor: Troupe holds it.',
  });

const CostReceiptOverdueSchema = z
  .object({
    ...common,
    type: z.literal('cost_receipt_overdue'),
    data: z.object({
      costId: z.uuid(),
      purpose: z.string().openapi({ description: 'What the cost is for.' }),
      buyerId: z.uuid().openapi({ description: 'Who bought it, and got its money.' }),
    }),
  })
  .openapi('CostReceiptOverdueNotification', {
    description:
      'To everyone who works in the project, once per cost: its buyer received the money two ' +
      "weeks ago and hasn't shown what they spent (#44). No actor: Troupe tells them.",
  });

const PayoutProposedSchema = z
  .object({
    ...common,
    type: z.literal('payout_proposed'),
    data: z.object({
      payoutId: z.uuid(),
      number: z.number().int().openapi({ description: 'The payout: 1, 2, 3, … in the project.' }),
      statementVersion: z.number().int().openapi({
        description: 'The version of its statement that waits for your approval.',
      }),
      heldCents: z.number().int().openapi({
        description: 'What the project holds to pay out, in cents of the payout currency.',
      }),
      currency: z.enum(SUPPORTED_CURRENCIES),
    }),
  })
  .openapi('PayoutProposedNotification', {
    description:
      "To everyone who works in a completed project: a payout's statement waits for their " +
      'approval, by hand (#40), again with each new version. The actor is the owner who ' +
      'proposed it; none when Troupe did, as the project was completed, or restated it.',
  });

const PayoutHeldSchema = z
  .object({
    ...common,
    type: z.literal('payout_held'),
    data: z.object({
      payoutId: z.uuid(),
      transferId: z.uuid(),
      amountCents: z
        .number()
        .int()
        .openapi({ description: 'What the transfer sends you, in cents.' }),
      currency: z.enum(SUPPORTED_CURRENCIES),
    }),
  })
  .openapi('PayoutHeldNotification', {
    description:
      'To a member whose transfer from an approved payout waits until their payout account can ' +
      'receive money (#40), and again two weeks on. No actor: Troupe holds it.',
  });

const SettleUpDueSchema = z
  .object({
    ...common,
    type: z.literal('settle_up_due'),
    data: z.object({
      sourceKey: z.string().openapi({ description: 'The settled-up source of the terms.' }),
      label: z.string().openapi({ description: 'The source, as the terms in force name it.' }),
      month: z.string().openapi({ description: 'The month to declare, `YYYY-MM`.' }),
    }),
  })
  .openapi('SettleUpDueNotification', {
    description:
      "To a settled-up source's receiver, on the first of the month: last month waits to be " +
      'declared, even if nothing came in (#100). No actor: Troupe reminds them.',
  });

const NotificationSchema = z
  .discriminatedUnion('type', [
    InvitationReceivedSchema,
    InvitationSuggestedSchema,
    MentionedSchema,
    TaskAssignedSchema,
    TermsWaitingSchema,
    ApplicationReceivedSchema,
    ApplicationDeclinedSchema,
    ApplicationAcceptedSchema,
    ReleaseDaySchema,
    SubmissionApprovedSchema,
    ChangesRequestedSchema,
    ReconciliationMismatchSchema,
    PayoutAccountNeededSchema,
    CampaignEndedSchema,
    CancelRequestedSchema,
    ProjectCancelledSchema,
    ShipByWarningSchema,
    ContributionRequestedSchema,
    ContributionReminderSchema,
    CostReleaseHeldSchema,
    CostReceiptOverdueSchema,
    PayoutProposedSchema,
    PayoutHeldSchema,
    SettleUpDueSchema,
  ])
  .openapi('Notification');

const NotificationPageSchema = z
  .object({ items: z.array(NotificationSchema), nextCursor: z.string().nullable() })
  .openapi('NotificationPage');

const UnreadCountSchema = z
  .object({ count: z.number().int().openapi({ example: 3 }) })
  .openapi('NotificationCount');

const PreferenceSchema = z
  .object({
    type: z.enum(NOTIFICATION_TYPES),
    inApp: z.boolean().openapi({ description: 'Whether it shows in the app.' }),
    email: z.boolean().openapi({
      description: 'Whether it is emailed, to your verified address.',
    }),
  })
  .openapi('NotificationPreference');

const PreferencesSchema = z
  .object({
    items: z.array(PreferenceSchema).openapi({
      description: 'Every type, always in the same order. Each is on until you turn it off.',
    }),
  })
  .openapi('NotificationPreferences');

const PreferencesChangeSchema = z
  .strictObject({
    items: z
      .array(PreferenceSchema.strict())
      .min(1)
      .max(NOTIFICATION_TYPES.length)
      .openapi({
        description:
          'The types to change, each once (422 `preferences_invalid`); the others stay as they ' +
          'are.',
      }),
  })
  .openapi('NotificationPreferencesChange');

const ReadAllSchema = z
  .strictObject({
    notificationId: z
      .uuid()
      .optional()
      .openapi({
        description:
          'The newest notification you have seen: it and older ones are marked read, and newer ' +
          'ones stay unread. All of them when left out.',
      }),
  })
  .openapi('NotificationsRead');

const InboxQuerySchema = PageQuerySchema.extend({
  unreadOnly: z
    .enum(['true', 'false'])
    .optional()
    .openapi({ description: 'Only the ones not read yet.', example: 'true' }),
});

const NotificationParamsSchema = z.object({
  notificationId: z.uuid().openapi({ param: { name: 'notificationId', in: 'path' } }),
});

const listNotifications = createRoute({
  method: 'get',
  path: '/api/v1/me/notifications',
  tags: ['Notifications'],
  summary: 'Your notifications',
  description:
    `Newest first, across your projects and invitations. ${PERSON_ONLY} Kept ` +
    `${RETENTION_DAYS} days, read or not; a project's go with it, and when you leave it. New ` +
    'ones arrive on your stream as `notification.created`.',
  request: { query: InboxQuerySchema },
  responses: {
    200: {
      description: 'A page of notifications.',
      content: { 'application/json': { schema: NotificationPageSchema } },
    },
    ...problemResponses(400, 401, 403, 422, 429, 502),
  },
});

const countUnread = createRoute({
  method: 'get',
  path: '/api/v1/me/notifications/unread-count',
  tags: ['Notifications'],
  summary: 'How many of your notifications are unread',
  description: PERSON_ONLY,
  responses: {
    200: {
      description: 'The count.',
      content: { 'application/json': { schema: UnreadCountSchema } },
    },
    ...problemResponses(401, 403, 429, 502),
  },
});

const markRead = createRoute({
  method: 'post',
  path: '/api/v1/me/notifications/{notificationId}/read',
  tags: ['Notifications'],
  summary: 'Mark a notification read',
  description:
    `${PERSON_ONLY} One read already keeps when it was first read. Someone else's is 404 ` +
    '`notification_not_found`, like one that does not exist.',
  request: { params: NotificationParamsSchema },
  responses: {
    204: { description: 'It is read.' },
    ...problemResponses(400, 401, 403, 404, 429, 502),
  },
});

const markAllRead = createRoute({
  method: 'post',
  path: '/api/v1/me/notifications/read-all',
  tags: ['Notifications'],
  summary: 'Mark your notifications read',
  description:
    `Every unread one, or those up to the newest you have seen. ${PERSON_ONLY} A notification ` +
    'you do not have is 404 `notification_not_found`.',
  request: {
    body: { required: false, content: { 'application/json': { schema: ReadAllSchema } } },
  },
  responses: {
    204: { description: 'They are read.' },
    ...problemResponses(400, 401, 403, 404, 429, 502),
  },
});

const getPreferences = createRoute({
  method: 'get',
  path: '/api/v1/me/notification-preferences',
  tags: ['Notifications'],
  summary: 'What you are notified about, and how',
  description: `For each type: in the app, by email, both or neither. ${PERSON_ONLY}`,
  responses: {
    200: {
      description: 'Your choice for every type.',
      content: { 'application/json': { schema: PreferencesSchema } },
    },
    ...problemResponses(401, 403, 429, 502),
  },
});

const putPreferences = createRoute({
  method: 'put',
  path: '/api/v1/me/notification-preferences',
  tags: ['Notifications'],
  summary: 'Choose what you are notified about, and how',
  description:
    'Sets each type you send, whole; the types you leave out keep their setting. Email off ' +
    `stops that type's emails from the next one on. ${PERSON_ONLY}`,
  request: {
    body: {
      required: true,
      content: { 'application/json': { schema: PreferencesChangeSchema } },
    },
  },
  responses: {
    200: {
      description: 'Your choice for every type, as it is now.',
      content: { 'application/json': { schema: PreferencesSchema } },
    },
    ...problemResponses(400, 401, 403, 422, 429, 502),
  },
});

function toNotification({
  notification,
  actor,
  project,
}: NotificationView): z.infer<typeof NotificationSchema> {
  // The type and its data, without the person's id or the event's.
  const content = { type: notification.type, data: notification.data } as NotificationContent;
  return {
    id: notification.id,
    project: project === null ? null : { id: project.id, title: project.title },
    actor: toPerson(actor),
    via: notification.via,
    createdAt: notification.createdAt.toISOString(),
    readAt: notification.readAt?.toISOString() ?? null,
    ...content,
  };
}

function toPreferences(
  preferences: readonly NotificationPreference[],
): z.infer<typeof PreferencesSchema> {
  return { items: preferences.map(({ type, inApp, email }) => ({ type, inApp, email })) };
}

export function registerNotificationRoutes(
  app: OpenAPIHono<AppEnv>,
  notifications: NotificationService,
): void {
  app.openapi(listNotifications, async (c) => {
    const { unreadOnly, ...page } = c.req.valid('query');
    const listed = await notifications.list(actorOf(c), {
      ...page,
      unreadOnly: unreadOnly === 'true',
    });
    return c.json({ items: listed.items.map(toNotification), nextCursor: listed.nextCursor }, 200);
  });

  app.openapi(countUnread, async (c) => {
    return c.json({ count: await notifications.unreadCount(actorOf(c)) }, 200);
  });

  app.openapi(markRead, async (c) => {
    await notifications.markRead(actorOf(c), c.req.valid('param').notificationId);
    return c.body(null, 204);
  });

  app.openapi(markAllRead, async (c) => {
    await notifications.markAllRead(actorOf(c), c.req.valid('json'));
    return c.body(null, 204);
  });

  app.openapi(getPreferences, async (c) => {
    return c.json(toPreferences(await notifications.preferences(actorOf(c))), 200);
  });

  app.openapi(putPreferences, async (c) => {
    const { items } = c.req.valid('json');
    return c.json(toPreferences(await notifications.updatePreferences(actorOf(c), items)), 200);
  });
}
