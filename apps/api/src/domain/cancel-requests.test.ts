import { describe, expect, it } from 'vitest';
import {
  approvedRequest,
  awaiting,
  type CancelRequest,
  type CancelRequestStatus,
  checkCancelReason,
  daysUntil,
  declinedRequest,
  hasApproved,
  LAST_WARNING,
  lapsedRequest,
  MAX_CANCEL_REASON_LENGTH,
  newCancelRequest,
  SHIP_BY_WARNINGS,
  shipByCancelDue,
  shipByCancelOn,
  shipByDate,
  type ShipByWarning,
  shipByWarningDue,
  unanimous,
  withApproval,
  withdrawnRequest,
} from './cancel-requests.js';
import { InvalidState, Validation } from './errors.js';

const asked = new Date('2027-02-01T10:00:00.000Z');
const later = new Date('2027-02-02T10:00:00.000Z');

function request(changes: Partial<CancelRequest> = {}): CancelRequest {
  return {
    ...newCancelRequest({
      id: 'request',
      projectId: 'project',
      requestedBy: 'ada',
      reason: 'Our lead left the film.',
      now: asked,
    }),
    ...changes,
  };
}

/** The field errors' codes, or a failure if it did not throw. */
function problems(work: () => unknown): (string | undefined)[] {
  try {
    work();
  } catch (error) {
    expect(error).toBeInstanceOf(Validation);
    return (error as Validation).fieldErrors.map(({ code }) => code);
  }
  throw new Error('It did not throw.');
}

describe('a new cancel request', () => {
  it('is open, and approved by the owner who asked', () => {
    expect(request()).toEqual({
      id: 'request',
      projectId: 'project',
      requestedBy: 'ada',
      reason: 'Our lead left the film.',
      status: 'open',
      approvals: [{ userId: 'ada', at: asked }],
      decidedBy: null,
      decidedAt: null,
      lapseReason: null,
      createdAt: asked,
      updatedAt: asked,
      version: 1,
    });
  });

  it(`takes a reason of 1 to ${MAX_CANCEL_REASON_LENGTH} characters, cleaned`, () => {
    expect(checkCancelReason('  We stopped.\r\nSorry.  ')).toBe('We stopped.\nSorry.');
    expect(checkCancelReason('é'.repeat(MAX_CANCEL_REASON_LENGTH))).toHaveLength(
      MAX_CANCEL_REASON_LENGTH,
    );
    expect(problems(() => checkCancelReason(' \n\t '))).toEqual(['reason_empty']);
    expect(problems(() => checkCancelReason('x'.repeat(MAX_CANCEL_REASON_LENGTH + 1)))).toEqual([
      'reason_too_long',
    ]);
  });
});

describe('deciding on a cancel request', () => {
  const working = ['ada', 'grace', 'linus'];

  it('adds each approval once, in order, until everyone working approved', () => {
    const graces = withApproval(request(), 'grace', later)!;
    expect(graces).toMatchObject({
      approvals: [
        { userId: 'ada', at: asked },
        { userId: 'grace', at: later },
      ],
      updatedAt: later,
      version: 2,
    });
    expect(withApproval(graces, 'grace', later)).toBeNull();
    expect(hasApproved(graces, 'grace')).toBe(true);
    expect(hasApproved(graces, 'linus')).toBe(false);
    expect(unanimous(graces, working)).toBe(false);
    expect(awaiting(graces, working)).toEqual(['linus']);

    const all = withApproval(graces, 'linus', later)!;
    expect(unanimous(all, working)).toBe(true);
    expect(awaiting(all, working)).toEqual([]);
    // Someone who approved and left doesn't count; someone who joined since does.
    expect(unanimous(all, ['ada', 'linus'])).toBe(true);
    expect(awaiting(all, ['ada', 'linus', 'alan'])).toEqual(['alan']);
  });

  it.each([
    ['approved', () => approvedRequest(request(), 'grace', later), 'grace', null],
    ['declined', () => declinedRequest(request(), 'grace', later), 'grace', null],
    ['withdrawn', () => withdrawnRequest(request(), later), 'ada', null],
    ['lapsed', () => lapsedRequest(request(), 'member_left', later), null, 'member_left'],
  ] as const)('ends it %s, as of then', (status, end, decidedBy, lapseReason) => {
    expect(end()).toMatchObject({
      status,
      decidedBy,
      decidedAt: later,
      lapseReason,
      updatedAt: later,
      version: 2,
    });
  });

  const ENDED: readonly Exclude<CancelRequestStatus, 'open'>[] = [
    'approved',
    'declined',
    'withdrawn',
    'lapsed',
  ];
  const ENDINGS = {
    approve: (ended: CancelRequest) => withApproval(ended, 'grace', later),
    'end approved': (ended: CancelRequest) => approvedRequest(ended, 'grace', later),
    decline: (ended: CancelRequest) => declinedRequest(ended, 'grace', later),
    withdraw: (ended: CancelRequest) => withdrawnRequest(ended, later),
    lapse: (ended: CancelRequest) => lapsedRequest(ended, 'member_joined', later),
  };

  it.each(ENDED.flatMap((status) => Object.keys(ENDINGS).map((change) => [status, change])))(
    'refuses a request %s to %s',
    (status, change) => {
      const ended = request({ status: status as CancelRequestStatus, decidedAt: asked });
      let caught: unknown;
      try {
        ENDINGS[change as keyof typeof ENDINGS](ended);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(InvalidState);
      expect(caught).toMatchObject({ code: 'cancel_request_closed' });
    },
  );
});

describe('the 90-day rule', () => {
  it('ships 90 days after the release date, by the calendar', () => {
    expect(shipByDate('2027-01-31')).toBe('2027-05-01');
    expect(shipByDate('2028-01-01')).toBe('2028-03-31');
    expect(shipByDate('2027-06-01')).toBe('2027-08-30');
  });

  it('counts the days to a date, and past it', () => {
    expect(daysUntil('2027-08-01', '2027-08-30')).toBe(29);
    expect(daysUntil('2027-08-30', '2027-08-30')).toBe(0);
    expect(daysUntil('2027-09-02', '2027-08-30')).toBe(-3);
    // Whole days, whatever the clocks do: 2027-03-14 is when the US moves its clocks.
    expect(daysUntil('2027-03-13', '2027-03-15')).toBe(2);
  });

  it.each([
    ['2027-07-30', [], null],
    ['2027-07-31', [], 30],
    ['2027-07-31', [30], null],
    ['2027-08-22', [30], null],
    ['2027-08-23', [30], 7],
    ['2027-08-23', [30, 7], null],
    // A sweep that starts late sends only the nearest warning.
    ['2027-08-28', [], 7],
    ['2027-09-10', [30], 7],
  ] as const)('on %s, having sent %j, warns %s days before 2027-08-30', (today, sent, due) => {
    expect(shipByWarningDue(today, '2027-08-30', new Set<ShipByWarning>(sent))).toBe(due);
  });

  it('warns furthest first, and last a week before', () => {
    expect(SHIP_BY_WARNINGS).toEqual([30, 7]);
    expect(LAST_WARNING).toBe(7);
  });

  it('cancels on the date, or a week after a last warning that came late', () => {
    expect(shipByCancelOn('2027-08-30', 30, '2027-07-31')).toBe('2027-08-30');
    expect(shipByCancelOn('2027-08-30', 30, '2027-08-29')).toBe('2027-08-30');
    expect(shipByCancelOn('2027-08-30', 7, '2027-08-23')).toBe('2027-08-30');
    expect(shipByCancelOn('2027-08-30', 7, '2027-08-28')).toBe('2027-09-04');
    expect(shipByCancelOn('2027-08-30', 7, '2027-09-10')).toBe('2027-09-17');
  });

  it('never cancels before the last warning, and on the day it names', () => {
    expect(shipByCancelDue('2027-09-30', '2027-08-30', null)).toBe(false);
    expect(shipByCancelDue('2027-08-29', '2027-08-30', '2027-08-23')).toBe(false);
    expect(shipByCancelDue('2027-08-30', '2027-08-30', '2027-08-23')).toBe(true);
    expect(shipByCancelDue('2027-09-03', '2027-08-30', '2027-08-28')).toBe(false);
    expect(shipByCancelDue('2027-09-04', '2027-08-30', '2027-08-28')).toBe(true);
  });
});
