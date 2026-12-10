import { describe, expect, it } from 'vitest';
import { Validation } from './errors.js';
import { type DomainEvent, InvalidEvent } from './events.js';
import {
  DEFAULT_SETTING,
  NOTIFICATION_CREATED,
  NOTIFICATION_TYPES,
  noticeOf,
  NOTIFYING_EVENT_TYPES,
  parsePreferences,
  preferencesFrom,
  settingFor,
} from './notifications.js';

const projectId = '0190b5c4-0000-7000-8000-000000000001';
const ada = '0190b5c4-0000-7000-8000-00000000000a';
const grace = '0190b5c4-0000-7000-8000-00000000000b';
const linus = '0190b5c4-0000-7000-8000-00000000000c';
const objectId = '0190b5c4-0000-7000-8000-0000000000f1';
const otherId = '0190b5c4-0000-7000-8000-0000000000f2';

function event(
  type: string,
  payload: Record<string, unknown>,
  overrides: Partial<DomainEvent> = {},
): DomainEvent {
  return {
    id: '0190b5c4-0000-7000-8000-0000000000e1',
    type,
    projectId,
    actorId: ada,
    via: 'web',
    audience: { kind: 'members' },
    payload,
    occurredAt: new Date('2026-03-01T09:00:00.000Z'),
    ...overrides,
  };
}

const message = {
  channelId: objectId,
  kind: 'task',
  taskId: otherId,
  messageId: otherId,
  authorId: ada,
  mentions: [grace, linus],
  assetIds: [],
};

describe('noticeOf', () => {
  it('tells the invitee of a sent invitation, found through the invitation', () => {
    expect(
      noticeOf(event('invitation.sent', { invitationId: objectId, status: 'pending' })),
    ).toEqual({
      kind: 'notify',
      projectId,
      content: { type: 'invitation_received', data: { invitationId: objectId } },
      recipients: { kind: 'invitee', invitationId: objectId },
    });
  });

  it("tells the owners of a member's suggestion", () => {
    const suggested = event('invitation.suggested', {
      invitationId: objectId,
      status: 'suggested',
    });
    expect(noticeOf(suggested)).toEqual({
      kind: 'notify',
      projectId,
      content: { type: 'invitation_suggested', data: { invitationId: objectId } },
      recipients: { kind: 'owners', invitationId: objectId },
    });
  });

  it('tells the members a message mentions, and on an edit only those it newly mentions', () => {
    const data = { channelId: objectId, messageId: otherId, channelKind: 'task', taskId: otherId };
    expect(noticeOf(event('message.posted', message))).toEqual({
      kind: 'notify',
      projectId,
      content: { type: 'mentioned', data },
      recipients: { kind: 'users', userIds: [grace, linus] },
    });
    const edited = { ...message, newMentions: [linus] };
    expect(noticeOf(event('message.edited', edited))).toMatchObject({
      content: { type: 'mentioned', data },
      recipients: { kind: 'users', userIds: [linus] },
    });
    expect(noticeOf(event('message.posted', { ...message, mentions: [] }))).toBeNull();
    expect(noticeOf(event('message.edited', { ...edited, newMentions: [] }))).toBeNull();
    // A project's channel has no task.
    expect(
      noticeOf(event('message.posted', { ...message, kind: 'project', taskId: null })),
    ).toMatchObject({ content: { data: { channelKind: 'project', taskId: null } } });
  });

  it('tells whoever is given a task or a checklist item, and nobody when it is given to nobody', () => {
    const task = { taskId: objectId, title: 'Edit the trailer', status: 'todo' };
    expect(noticeOf(event('task.created', { ...task, assigneeId: grace }))).toEqual({
      kind: 'notify',
      projectId,
      content: {
        type: 'task_assigned',
        data: { taskId: objectId, title: 'Edit the trailer', itemId: null, itemText: null },
      },
      recipients: { kind: 'users', userIds: [grace] },
    });
    expect(noticeOf(event('task.created', { ...task, assigneeId: null }))).toBeNull();

    const updated = { taskId: objectId, title: 'Edit the trailer', assigneeId: grace };
    expect(
      noticeOf(event('task.updated', { ...updated, fields: ['title', 'assigneeId'] })),
    ).toMatchObject({ recipients: { kind: 'users', userIds: [grace] } });
    // Another field changed, or the task was taken from someone.
    expect(noticeOf(event('task.updated', { ...updated, fields: ['title'] }))).toBeNull();
    expect(
      noticeOf(event('task.updated', { ...updated, assigneeId: null, fields: ['assigneeId'] })),
    ).toBeNull();

    const item = {
      taskId: objectId,
      title: 'Book the venue',
      itemId: otherId,
      text: 'Call the caterer',
      assigneeId: linus,
      done: false,
    };
    const itemData = {
      taskId: objectId,
      title: 'Book the venue',
      itemId: otherId,
      itemText: 'Call the caterer',
    };
    expect(noticeOf(event('checklist.item_added', item))).toMatchObject({
      content: { type: 'task_assigned', data: itemData },
      recipients: { kind: 'users', userIds: [linus] },
    });
    expect(
      noticeOf(event('checklist.item_changed', { ...item, fields: ['assigneeId'] })),
    ).toMatchObject({ content: { data: itemData } });
    expect(noticeOf(event('checklist.item_changed', { ...item, fields: ['done'] }))).toBeNull();
  });

  it('tells the members yet to accept proposed terms', () => {
    const proposed = event('terms.proposed', {
      proposalId: objectId,
      version: 2,
      parentVersion: 1,
      supersededVersion: 1,
    });
    expect(noticeOf(proposed)).toEqual({
      kind: 'notify',
      projectId,
      content: { type: 'terms_waiting', data: { proposalId: objectId, version: 2 } },
      recipients: { kind: 'awaiting_acceptance', version: 2 },
    });
  });

  it('tells the owners of an application, and the applicant once it is decided', () => {
    const application = {
      applicationId: objectId,
      applicantId: linus,
      roleId: otherId,
      roleTitle: 'Editor',
    };
    const data = { applicationId: objectId, roleId: otherId, roleTitle: 'Editor' };

    expect(noticeOf(event('application.submitted', application, { actorId: linus }))).toEqual({
      kind: 'notify',
      projectId,
      content: { type: 'application_received', data },
      recipients: { kind: 'reviewers', applicationId: objectId },
    });
    expect(noticeOf(event('application.declined', application))).toEqual({
      kind: 'notify',
      projectId,
      content: { type: 'application_declined', data },
      recipients: { kind: 'applicant', applicationId: objectId, status: 'declined' },
    });
    // Accepted, they are joining the project (#94).
    expect(noticeOf(event('application.accepted', application))).toEqual({
      kind: 'notify',
      projectId,
      content: { type: 'application_accepted', data },
      recipients: { kind: 'applicant', applicationId: objectId, status: 'accepted' },
    });
    expect(
      noticeOf(event('application.declined', { ...application, roleTitle: null })),
    ).toMatchObject({ content: { data: { roleTitle: null } } });
    // A withdrawal tells nobody: the owners see it among the applications.
    expect(noticeOf(event('application.withdrawn', application))).toBeNull();
  });

  it('tells the submitter when owners approve their work or ask for changes, and nobody else', () => {
    const reviewed = {
      submissionId: objectId,
      taskId: otherId,
      title: 'Cut the trailer',
      revision: 2,
      submittedBy: grace,
      reviewId: objectId,
    };
    const data = { submissionId: objectId, taskId: otherId, title: 'Cut the trailer', revision: 2 };
    expect(
      noticeOf(
        event('submission.approved', {
          ...reviewed,
          deliverableKey: null,
          approvedBy: [ada, linus],
          selfApproval: false,
        }),
      ),
    ).toEqual({
      kind: 'notify',
      projectId,
      content: { type: 'submission_approved', data },
      recipients: { kind: 'users', userIds: [grace] },
    });
    expect(noticeOf(event('submission.changes_requested', reviewed))).toEqual({
      kind: 'notify',
      projectId,
      content: { type: 'changes_requested', data },
      recipients: { kind: 'users', userIds: [grace] },
    });
    // One approval of several asked for is news for the owners' review screen, not a notice.
    expect(
      noticeOf(event('submission.approval_added', { ...reviewed, approvals: 1, required: 2 })),
    ).toBeNull();
    expect(() => noticeOf(event('submission.approved', { ...reviewed, revision: 0 }))).toThrow(
      'no valid "revision"',
    );
  });

  it("tells a project's owners what a reconciliation couldn't fix, and nothing when it fixed all", () => {
    const completed = { reconciliationId: objectId, checked: 4, recorded: 1, mismatches: 2 };
    const daily = { via: 'system', audience: { kind: 'owners' } } as const;

    expect(noticeOf(event('reconciliation.completed', completed, daily))).toEqual({
      kind: 'notify',
      projectId,
      content: {
        type: 'reconciliation_mismatch',
        data: { reconciliationId: objectId, mismatches: 2 },
      },
      recipients: { kind: 'project_owners' },
    });
    expect(noticeOf(event('reconciliation.completed', { ...completed, mismatches: 0 }))).toBeNull();
    expect(() =>
      noticeOf(event('reconciliation.completed', { ...completed, mismatches: -1 })),
    ).toThrow('no valid "mismatches"');
  });

  it('reminds the members terms pay to set up their payout account, each by name', () => {
    const needed = { userIds: [grace, linus], agreementVersion: 2 };
    const reminder = {
      via: 'system',
      audience: { kind: 'users', userIds: [grace, linus] },
    } as const;

    expect(noticeOf(event('payout_account.needed', needed, reminder))).toEqual({
      kind: 'notify',
      projectId,
      content: { type: 'payout_account_needed', data: { agreementVersion: 2 } },
      recipients: { kind: 'users', userIds: [grace, linus] },
    });
    expect(() =>
      noticeOf(event('payout_account.needed', { ...needed, agreementVersion: 0 }, reminder)),
    ).toThrow('no valid "agreementVersion"');
    expect(() =>
      noticeOf(event('payout_account.needed', { ...needed, userIds: ['ada'] }, reminder)),
    ).toThrow('no valid "userIds"');
  });

  it.each([
    ['campaign.funded', 'funded', 'system'],
    ['campaign.failed', 'failed', 'system'],
    ['campaign.cancelled', 'cancelled', 'web'],
  ] as const)(
    'tells everyone who works in the project that its campaign ended: %s',
    (type, outcome, via) => {
      const ended = { campaignId: objectId, version: 3 };
      expect(noticeOf(event(type, ended, { via, audience: { kind: 'members' } }))).toEqual({
        kind: 'notify',
        projectId,
        content: { type: 'campaign_ended', data: { campaignId: objectId, outcome } },
        recipients: { kind: 'project_members' },
      });
      expect(() => noticeOf(event(type, { ...ended, campaignId: 'c1' }))).toThrow(
        'no valid "campaignId"',
      );
    },
  );

  it('asks whoever works in the project and has yet to approve about a request to cancel it (#99)', () => {
    expect(noticeOf(event('project.cancel_requested', { requestId: objectId }))).toEqual({
      kind: 'notify',
      projectId,
      content: { type: 'cancel_requested', data: { requestId: objectId } },
      recipients: { kind: 'cancel_awaiting', requestId: objectId },
    });
    expect(() => noticeOf(event('project.cancel_requested', { requestId: 'r1' }))).toThrow(
      'no valid "requestId"',
    );
  });

  it.each([
    ['members', 'web', objectId, null],
    ['ship_by_rule', 'system', null, '2027-08-30'],
  ] as const)(
    'tells everyone who works in the project that it was cancelled (#99): by %s',
    (by, via, requestId, shipBy) => {
      const cancelled = { campaignId: objectId, requestId, by, shipBy };
      expect(
        noticeOf(event('project.cancelled', cancelled, { via, audience: { kind: 'everyone' } })),
      ).toEqual({
        kind: 'notify',
        projectId,
        content: { type: 'project_cancelled', data: { campaignId: objectId, by } },
        recipients: { kind: 'project_members' },
      });
      expect(() => noticeOf(event('project.cancelled', { ...cancelled, by: 'owner' }))).toThrow(
        'no valid "by"',
      );
    },
  );

  it('warns everyone who works in the project before the 90-day rule cancels it (#99)', () => {
    const warned = {
      releaseDate: '2027-06-01',
      shipBy: '2027-08-30',
      cancelOn: '2027-09-04',
      days: 7,
    };
    expect(noticeOf(event('project.ship_by_warned', warned, { via: 'system' }))).toEqual({
      kind: 'notify',
      projectId,
      content: { type: 'ship_by_warning', data: { shipBy: '2027-08-30', cancelOn: '2027-09-04' } },
      recipients: { kind: 'project_members' },
    });
    expect(() =>
      noticeOf(event('project.ship_by_warned', { ...warned, cancelOn: '4 September' })),
    ).toThrow('no valid "cancelOn"');
  });

  it.each([
    ['contribution.requested', 'contribution_requested'],
    ['contribution.reminded', 'contribution_reminder'],
  ] as const)('tells only the member asked to pay a share of a cost (#43): %s', (type, notice) => {
    const asked = {
      costId: objectId,
      contributionId: otherId,
      userId: grace,
      purpose: 'Studio rental',
      amountCents: 10_000,
      currency: 'usd',
      deadline: '2026-03-15T09:00:00.000Z',
      payBy: '2026-03-15',
    };
    const audience = { kind: 'users', userIds: [grace] } as const;
    expect(noticeOf(event(type, asked, { via: 'system', audience }))).toEqual({
      kind: 'notify',
      projectId,
      content: {
        type: notice,
        data: {
          costId: objectId,
          contributionId: otherId,
          purpose: 'Studio rental',
          amountCents: 10_000,
          currency: 'usd',
          payBy: '2026-03-15',
        },
      },
      recipients: { kind: 'users', userIds: [grace] },
    });
    expect(() => noticeOf(event(type, { ...asked, currency: 'jpy' }))).toThrow(
      'no valid "currency"',
    );
    expect(() => noticeOf(event(type, { ...asked, payBy: '15 March' }))).toThrow(
      'no valid "payBy"',
    );
  });

  it("tells only a cost's buyer that the money is held until their payout account is ready (#44)", () => {
    const held = {
      costId: objectId,
      version: 1,
      buyerId: grace,
      purpose: 'Studio rental',
      amountCents: 20_000,
      currency: 'usd',
      holdUntil: '2026-03-22',
    };
    expect(noticeOf(event('cost.release_held', held, { via: 'system' }))).toEqual({
      kind: 'notify',
      projectId,
      content: {
        type: 'cost_release_held',
        data: {
          costId: objectId,
          purpose: 'Studio rental',
          amountCents: 20_000,
          currency: 'usd',
          holdUntil: '2026-03-22',
        },
      },
      recipients: { kind: 'users', userIds: [grace] },
    });
    expect(() => noticeOf(event('cost.release_held', { ...held, holdUntil: '22 March' }))).toThrow(
      'no valid "holdUntil"',
    );
    expect(() => noticeOf(event('cost.release_held', { ...held, buyerId: 7 }))).toThrow(
      'no valid "buyerId"',
    );
  });

  it("tells everyone who works in the project that a cost's receipt is overdue (#44)", () => {
    const overdue = { costId: objectId, version: 1, purpose: 'Studio rental', buyerId: grace };
    expect(noticeOf(event('cost.receipt_overdue', overdue, { via: 'system' }))).toEqual({
      kind: 'notify',
      projectId,
      content: {
        type: 'cost_receipt_overdue',
        data: { costId: objectId, purpose: 'Studio rental', buyerId: grace },
      },
      recipients: { kind: 'project_members' },
    });
    expect(() => noticeOf(event('cost.receipt_overdue', { ...overdue, purpose: null }))).toThrow(
      'no valid "purpose"',
    );
  });

  it("asks everyone who works in the project to approve a payout's statement, each version (#40)", () => {
    const facts = {
      payoutId: objectId,
      number: 2,
      statementVersion: 3,
      heldCents: 0,
      currency: 'usd',
    };
    for (const type of ['payout.proposed', 'payout.restated']) {
      expect(noticeOf(event(type, facts, { via: 'system' }))).toEqual({
        kind: 'notify',
        projectId,
        content: { type: 'payout_proposed', data: facts },
        recipients: { kind: 'project_members' },
      });
    }
    expect(() => noticeOf(event('payout.proposed', { ...facts, statementVersion: -1 }))).toThrow(
      'no valid "statementVersion"',
    );
    expect(() => noticeOf(event('payout.restated', { ...facts, currency: 'jpy' }))).toThrow(
      'no valid "currency"',
    );
  });

  it('tells only its member that a transfer waits for their payout account, and again later (#40)', () => {
    const held = {
      payoutId: objectId,
      transferId: otherId,
      userId: grace,
      amountCents: 40_000,
      currency: 'cad',
    };
    for (const type of ['transfer.held', 'transfer.still_held']) {
      expect(noticeOf(event(type, held, { via: 'system' }))).toEqual({
        kind: 'notify',
        projectId,
        content: {
          type: 'payout_held',
          data: { payoutId: objectId, transferId: otherId, amountCents: 40_000, currency: 'cad' },
        },
        recipients: { kind: 'users', userIds: [grace] },
      });
    }
    expect(() => noticeOf(event('transfer.held', { ...held, userId: 'grace' }))).toThrow(
      'no valid "userId"',
    );
  });

  it("reminds only a settled-up source's receiver to declare last month (#100)", () => {
    const reminded = { sourceKey: 'adsense', label: 'AdSense', month: '2027-02', userId: grace };
    expect(noticeOf(event('settle_up.reminded', reminded, { via: 'system' }))).toEqual({
      kind: 'notify',
      projectId,
      content: {
        type: 'settle_up_due',
        data: { sourceKey: 'adsense', label: 'AdSense', month: '2027-02' },
      },
      recipients: { kind: 'users', userIds: [grace] },
    });
    expect(() =>
      noticeOf(event('settle_up.reminded', { ...reminded, month: '2027-2' }, { via: 'system' })),
    ).toThrow('no valid "month"');
  });

  it('forgets what a member who left was told, and everything of a deleted account', () => {
    const left = event('member.left', { membershipId: objectId, userId: grace, reason: 'left' });
    expect(noticeOf(left)).toEqual({ kind: 'forget_member', projectId, userId: grace });
    const deleted = event('user.deleted', { userId: grace }, { projectId: null });
    expect(noticeOf(deleted)).toEqual({ kind: 'forget_user', userId: grace });
  });

  it('asks nothing of other events, its own included', () => {
    for (const type of ['task.moved', 'terms.accepted', 'project.created', NOTIFICATION_CREATED]) {
      expect(noticeOf(event(type, {}))).toBeNull();
    }
    expect(NOTIFYING_EVENT_TYPES).not.toContain(NOTIFICATION_CREATED);
  });

  it('refuses a notifying event that lacks what its type carries: a bug', () => {
    expect(() => noticeOf(event('invitation.sent', {}))).toThrow(InvalidEvent);
    expect(() => noticeOf(event('message.posted', { ...message, mentions: ['ada'] }))).toThrow(
      'no valid "mentions"',
    );
    expect(() => noticeOf(event('message.posted', { ...message, kind: 'dm' }))).toThrow(
      'no valid "kind"',
    );
    expect(() => noticeOf(event('task.updated', { taskId: objectId, assigneeId: grace }))).toThrow(
      'no valid "fields"',
    );
    expect(() =>
      noticeOf(event('task.created', { taskId: objectId, title: 7, assigneeId: grace })),
    ).toThrow('no valid "title"');
    expect(() => noticeOf(event('terms.proposed', { proposalId: objectId, version: 0 }))).toThrow(
      'no valid "version"',
    );
    expect(() =>
      noticeOf(event('invitation.sent', { invitationId: objectId }, { projectId: null })),
    ).toThrow('has no project');
    expect(() =>
      noticeOf(event('application.submitted', { applicationId: objectId, roleTitle: 'Editor' })),
    ).toThrow('no valid "roleId"');
    expect(() =>
      noticeOf(
        event('application.declined', { applicationId: objectId, roleId: otherId, roleTitle: 1 }),
      ),
    ).toThrow('no valid "roleTitle"');
  });
});

describe('preferences', () => {
  it('has every type in the app and by email until its person turns it off', () => {
    expect(DEFAULT_SETTING).toEqual({ inApp: true, email: true });
    expect(preferencesFrom([])).toEqual(
      NOTIFICATION_TYPES.map((type) => ({ type, inApp: true, email: true })),
    );
    const saved = [{ type: 'mentioned', inApp: true, email: false }] as const;
    expect(preferencesFrom(saved).find(({ type }) => type === 'mentioned')).toEqual(saved[0]);
    expect(settingFor(saved, 'mentioned')).toEqual({ inApp: true, email: false });
    expect(settingFor(saved, 'terms_waiting')).toEqual(DEFAULT_SETTING);
  });

  it('takes a change of known types, each named once', () => {
    expect(
      parsePreferences([
        { type: 'terms_waiting', inApp: false, email: true },
        { type: 'mentioned', inApp: true, email: false },
      ]),
    ).toEqual([
      { type: 'terms_waiting', inApp: false, email: true },
      { type: 'mentioned', inApp: true, email: false },
    ]);

    const refusal = (items: Parameters<typeof parsePreferences>[0]) => {
      try {
        parsePreferences(items);
      } catch (error) {
        expect(error).toBeInstanceOf(Validation);
        expect((error as Validation).code).toBe('preferences_invalid');
        return (error as Validation).fieldErrors[0];
      }
      throw new Error('accepted');
    };
    expect(refusal([])).toMatchObject({ path: 'items', code: 'preferences_empty' });
    expect(refusal([{ type: 'digest', inApp: true, email: true }])).toMatchObject({
      path: 'items.0.type',
      code: 'type_unknown',
      message: expect.stringContaining('invitation_received') as string,
    });
    expect(
      refusal([
        { type: 'mentioned', inApp: true, email: true },
        { type: 'mentioned', inApp: false, email: false },
      ]),
    ).toEqual({
      path: 'items.1.type',
      code: 'type_repeated',
      message: 'mentioned is there twice.',
    });
  });
});
