import { describe, expect, it } from 'vitest';
import {
  accepted,
  MAX_REJECT_REASON_LENGTH,
  MAX_SOURCE_MESSAGES,
  parseProposal,
  parseRejectReason,
  rejected,
  type TaskProposal,
  titleKey,
} from './task-proposals.js';

const ID = '00000000-0000-7000-8000-000000000001';
const AT = new Date('2026-02-01T10:00:00.000Z');

const pending: TaskProposal = {
  id: '00000000-0000-7000-8000-00000000000a',
  projectId: '00000000-0000-7000-8000-00000000000b',
  title: 'Cut the trailer',
  description: null,
  kind: 'work',
  suggestedAssigneeId: null,
  dueDate: null,
  sourceMessageIds: [],
  status: 'pending',
  proposedBy: ID,
  via: 'claude_code',
  createdAt: AT,
  decidedBy: null,
  decidedAt: null,
  taskId: null,
  rejectReason: null,
  version: 1,
};

describe('parseProposal', () => {
  it("cleans a proposal by a task's rules, and keeps each source message once", () => {
    expect(
      parseProposal({
        title: '  Cut   the trailer ',
        description: ' Ninety seconds.\n\nVertical. ',
        kind: 'ops',
        suggestedAssigneeId: ID,
        dueDate: '2026-03-01',
        sourceMessageIds: [ID, ID],
      }),
    ).toEqual({
      title: 'Cut the trailer',
      description: 'Ninety seconds.\n\nVertical.',
      kind: 'ops',
      suggestedAssigneeId: ID,
      dueDate: '2026-03-01',
      sourceMessageIds: [ID],
    });
    expect(parseProposal({ title: 'Book the bus', description: '  ' })).toEqual({
      title: 'Book the bus',
      description: null,
      kind: 'work',
      suggestedAssigneeId: null,
      dueDate: null,
      sourceMessageIds: [],
    });
  });

  it('reports every problem at once', () => {
    let error: unknown;
    try {
      parseProposal({
        title: ' ',
        dueDate: '2026-02-30',
        suggestedAssigneeId: 'grace',
        sourceMessageIds: ['not-an-id'],
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).toMatchObject({
      code: 'task_proposal_invalid',
      fieldErrors: [
        { path: 'title', code: 'title_empty' },
        { path: 'dueDate', code: 'date_invalid' },
        { path: 'suggestedAssigneeId', code: 'not_a_member' },
        { path: 'sourceMessageIds', code: 'message_unknown' },
      ],
    });
  });

  it('names at most a set number of messages', () => {
    const ids = Array.from(
      { length: MAX_SOURCE_MESSAGES + 1 },
      (_, n) => `00000000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`,
    );
    expect(() => parseProposal({ title: 'Edit', sourceMessageIds: ids })).toThrow(
      expect.objectContaining({
        fieldErrors: [expect.objectContaining({ code: 'too_many_messages' })],
      }) as Error,
    );
  });
});

describe('parseRejectReason', () => {
  it('keeps a reason cleaned, and none for nothing', () => {
    expect(parseRejectReason('  We have this one already. ')).toBe('We have this one already.');
    expect(parseRejectReason('   ')).toBeNull();
    expect(parseRejectReason(null)).toBeNull();
    expect(parseRejectReason(undefined)).toBeNull();
    expect(() => parseRejectReason('x'.repeat(MAX_REJECT_REASON_LENGTH + 1))).toThrow(
      expect.objectContaining({
        code: 'task_proposal_invalid',
        fieldErrors: [expect.objectContaining({ path: 'reason', code: 'reason_too_long' })],
      }) as Error,
    );
  });
});

describe('deciding a proposal', () => {
  const decision = { by: ID, at: AT };
  const taskId = '00000000-0000-7000-8000-00000000000c';

  it('accepts a pending proposal with the task it made', () => {
    expect(accepted(pending, taskId, decision)).toEqual({
      ...pending,
      status: 'accepted',
      decidedBy: ID,
      decidedAt: AT,
      taskId,
      version: 2,
    });
  });

  it('rejects a pending proposal, with or without a reason', () => {
    expect(rejected(pending, 'Done already', decision)).toEqual({
      ...pending,
      status: 'rejected',
      decidedBy: ID,
      decidedAt: AT,
      rejectReason: 'Done already',
      version: 2,
    });
  });

  it('decides each proposal once', () => {
    for (const decided of [
      accepted(pending, taskId, decision),
      rejected(pending, null, decision),
    ]) {
      for (const decide of [
        () => accepted(decided, taskId, decision),
        () => rejected(decided, null, decision),
      ]) {
        expect(decide).toThrow(
          expect.objectContaining({
            code: 'task_proposal_decided',
            details: { status: decided.status },
          }) as Error,
        );
      }
    }
  });
});

describe('titleKey', () => {
  it('compares cleaned titles regardless of case', () => {
    expect(titleKey('Cut the Trailer')).toBe(titleKey('cut the trailer'));
    expect(titleKey('Cut the trailer')).not.toBe(titleKey('Cut the trailers'));
  });
});
