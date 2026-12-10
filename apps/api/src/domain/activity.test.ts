import { describe, expect, it } from 'vitest';
import { activityFrom, matchesType, objectOf, TYPE_FILTER } from './activity.js';
import type { DomainEvent } from './events.js';

const PROJECT = '00000000-0000-7000-8000-0000000000aa';
const OBJECT = '00000000-0000-7000-8000-0000000000bb';

function event(overrides: Partial<DomainEvent> = {}): DomainEvent {
  return {
    id: '00000000-0000-7000-8000-000000000001',
    type: 'terms.proposed',
    projectId: PROJECT,
    actorId: '00000000-0000-7000-8000-000000000002',
    via: 'claude_code',
    audience: { kind: 'users', userIds: ['00000000-0000-7000-8000-000000000003'] },
    payload: { proposalId: OBJECT, version: 2 },
    occurredAt: new Date('2026-03-01T09:00:00.000Z'),
    ...overrides,
  };
}

describe('activityFrom', () => {
  it('keeps the event as an entry: its id, actor, channel, facts and audience', () => {
    const source = event();
    expect(activityFrom(source)).toEqual({
      id: source.id,
      projectId: PROJECT,
      type: 'terms.proposed',
      actorId: source.actorId,
      via: 'claude_code',
      object: { kind: 'proposal', id: OBJECT },
      data: { proposalId: OBJECT, version: 2 },
      audience: source.audience,
      createdAt: source.occurredAt,
    });
  });

  it('makes no entry of an event outside any project', () => {
    expect(activityFrom(event({ type: 'user.deleted', projectId: null }))).toBeNull();
  });

  it('makes no entry of a task put elsewhere in its own column', () => {
    const reordered = event({ type: 'task.reordered', payload: { taskId: OBJECT } });
    expect(activityFrom(reordered)).toBeNull();
    expect(activityFrom({ ...reordered, type: 'task.moved' })).not.toBeNull();
  });

  it('makes no entry of a checklist item put elsewhere in its checklist', () => {
    const moved = event({ type: 'checklist.item_moved', payload: { taskId: OBJECT } });
    expect(activityFrom(moved)).toBeNull();
    expect(activityFrom({ ...moved, type: 'checklist.item_checked' })).not.toBeNull();
  });

  it('makes no entry of a role put elsewhere in the list', () => {
    const reordered = event({ type: 'role.reordered', payload: { roleId: OBJECT } });
    expect(activityFrom(reordered)).toBeNull();
    for (const type of ['role.opened', 'role.updated', 'role.closed']) {
      expect(activityFrom({ ...reordered, type })).not.toBeNull();
    }
  });

  it('makes no entry of asking a member for their share of a cost, or reminding them (#43)', () => {
    const payload = { costId: OBJECT, contributionId: OBJECT };
    for (const type of ['contribution.requested', 'contribution.reminded']) {
      expect(activityFrom(event({ type, payload }))).toBeNull();
    }
    for (const type of ['contribution.paid', 'cost.funding', 'cost.funded']) {
      expect(activityFrom(event({ type, payload }))).not.toBeNull();
    }
  });

  it.each(['message.posted', 'message.edited', 'message.deleted'])(
    'makes no entry of chat: %s is read in its channel',
    (type) => {
      expect(activityFrom(event({ type, payload: { messageId: OBJECT } }))).toBeNull();
    },
  );
});

describe('objectOf', () => {
  it.each([
    ['project.updated', {}, { kind: 'project', id: PROJECT }],
    ['member.role_changed', { membershipId: OBJECT }, { kind: 'membership', id: OBJECT }],
    ['terms.cancelled', { proposalId: OBJECT }, { kind: 'proposal', id: OBJECT }],
    ['agreement.created', { agreementId: OBJECT }, { kind: 'agreement', id: OBJECT }],
    ['invitation.expired', { invitationId: OBJECT }, { kind: 'invitation', id: OBJECT }],
    // Later subjects name their objects the same way, with no change here.
    ['task.created', { taskId: OBJECT }, { kind: 'task', id: OBJECT }],
    ['checklist.item_checked', { taskId: OBJECT, itemId: PROJECT }, { kind: 'task', id: OBJECT }],
    ['ops_task.done', { opsTaskId: OBJECT }, { kind: 'ops_task', id: OBJECT }],
    [
      'task_proposal.accepted',
      { taskProposalId: OBJECT, taskId: PROJECT },
      { kind: 'task_proposal', id: OBJECT },
    ],
    ['note.added', { noteId: PROJECT, taskId: OBJECT }, { kind: 'task', id: OBJECT }],
    [
      'applicant_note.added',
      { noteId: PROJECT, applicationId: OBJECT, applicantId: PROJECT },
      { kind: 'application', id: OBJECT },
    ],
    ['role.closed', { roleId: OBJECT, title: 'Editor' }, { kind: 'role', id: OBJECT }],
  ])('finds what %s is about', (type, payload, object) => {
    expect(objectOf({ type, projectId: PROJECT, payload })).toEqual(object);
  });

  it.each([
    ['terms.proposed', {}],
    ['terms.proposed', { proposalId: 42 }],
    ['terms.proposed', { proposalId: 'not-an-id' }],
    ['member.joined', { userId: OBJECT }],
  ])('names nothing when %s holds no id of its object (%o)', (type, payload) => {
    expect(objectOf({ type, projectId: PROJECT, payload })).toBeNull();
  });

  it('names no project for a project event without one', () => {
    expect(objectOf({ type: 'project.deleted', projectId: null, payload: {} })).toBeNull();
  });
});

describe('type filters', () => {
  it('match a whole type, or every type of a subject, and nothing else', () => {
    expect(matchesType('terms.proposed', 'terms.proposed')).toBe(true);
    expect(matchesType('terms.proposed', 'terms')).toBe(true);
    expect(matchesType('terms.proposed', 'term')).toBe(false);
    expect(matchesType('terms.proposed', 'terms.prop')).toBe(false);
    expect(matchesType('termsheet.sent', 'terms')).toBe(false);
  });

  it.each(['terms', 'terms.proposed', 'member.role_changed', 'ops_task'])('accept %j', (filter) => {
    expect(TYPE_FILTER.test(filter)).toBe(true);
  });

  it.each(['', 'Terms', 'terms.', '.terms', 'terms..proposed', 'terms%', '1terms', 'terms.*'])(
    'refuse %j',
    (filter) => {
      expect(TYPE_FILTER.test(filter)).toBe(false);
    },
  );
});
