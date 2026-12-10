import { describe, expect, it } from 'vitest';
import {
  assertEscalatable,
  assertUnblocked,
  blockingCodes,
  type CheckSubject,
  type Finding,
  newEscalation,
  ruleFindings,
} from './checks.js';
import type { ApprovedDelivery } from './reviews.js';
import type { Revision, Submission, SubmissionStatus } from './submissions.js';
import type { Deliverable } from './terms.js';

/** Grace first handed in the trailer on 9 December, at 10:00 UTC. */
const HANDED_IN = new Date('2026-12-09T10:00:00.000Z');
const CUT = 'https://youtu.be/nightmarket';

function deliverable(key: string, overrides: Partial<Deliverable> = {}): Deliverable {
  return {
    key,
    userId: 'grace',
    description: `Cut the ${key}`,
    quantity: 1,
    dueDate: null,
    ...overrides,
  };
}

function submission(overrides: Partial<Submission> = {}): Submission {
  return {
    id: 'submission-1',
    projectId: 'film',
    taskId: 'trailer',
    deliverableKey: 'trailer',
    submittedBy: 'grace',
    status: 'open',
    currentRevision: 1,
    withdrawnReason: null,
    createdAt: HANDED_IN,
    updatedAt: HANDED_IN,
    version: 1,
    ...overrides,
  };
}

function revision(links: readonly string[], assetIds: readonly string[] = []): Revision {
  return {
    submissionId: 'submission-1',
    number: 1,
    note: null,
    links,
    assetIds,
    via: 'web',
    submittedAt: HANDED_IN,
  };
}

/** Approved work on another task, towards a deliverable: `pieces` files. */
function approved(id: string, deliverableKey: string, pieces: number): ApprovedDelivery {
  return {
    submission: submission({ id, deliverableKey, status: 'approved' }),
    revision: revision(
      [],
      Array.from({ length: pieces }, (_, index) => `${id}-file-${String(index)}`),
    ),
  };
}

/** Grace's trailer, one file and no link, under an agreement with the trailer and three clips. */
function subject(overrides: Partial<CheckSubject> = {}): CheckSubject {
  return {
    submission: submission(),
    revision: revision([], ['cover']),
    task: { dueDate: null },
    deliverables: [deliverable('trailer'), deliverable('clips', { quantity: 3 })],
    approved: [],
    timezone: 'UTC',
    ...overrides,
  };
}

const codes = (findings: readonly Finding[]) => findings.map(({ code }) => code);

describe('ruleFindings', () => {
  it('finds nothing in work that delivers its part on time, with no links', () => {
    expect(ruleFindings(subject())).toEqual([]);
  });

  it('blocks work for a deliverable the agreement in force does not have, or before any', () => {
    const dropped = ruleFindings(subject({ deliverables: [deliverable('clips')] }));
    expect(dropped).toEqual([
      {
        source: 'rules',
        severity: 'blocking',
        code: 'deliverable_not_agreed',
        message: expect.stringContaining("the agreement in force doesn't have") as string,
        target: null,
      },
    ]);
    expect(codes(ruleFindings(subject({ deliverables: null })))).toEqual([
      'deliverable_not_agreed',
    ]);
    // Work on a task that counts for no deliverable has nothing to match.
    const unlinked = submission({ deliverableKey: null });
    expect(ruleFindings(subject({ submission: unlinked, deliverables: null }))).toEqual([]);
  });

  it.each([
    // [pieces approved before, pieces in this revision, codes, message]
    [0, 1, ['incomplete'], 'This brings its deliverable to 1 of the 3 pieces it asks for.'],
    [1, 1, ['incomplete'], 'This brings its deliverable to 2 of the 3 pieces it asks for.'],
    [2, 1, [], null],
    [2, 2, ['more_than_asked'], 'This brings its deliverable to 4 pieces: it asks for 3.'],
  ] as const)(
    'counts %i approved pieces and %i handed in towards a deliverable of 3',
    (before, pieces, expected, message) => {
      const findings = ruleFindings(
        subject({
          submission: submission({ deliverableKey: 'clips' }),
          revision: revision(
            [],
            Array.from({ length: pieces }, (_, index) => `clip-${String(index)}`),
          ),
          approved: before === 0 ? [] : [approved('earlier', 'clips', before)],
        }),
      );
      expect(codes(findings)).toEqual(expected);
      if (message !== null) {
        expect(findings[0]).toMatchObject({
          source: 'rules',
          severity: expected[0] === 'incomplete' ? 'warning' : 'info',
          message,
          target: null,
        });
      }
    },
  );

  it('counts only approved work towards the same deliverable, and never this work twice', () => {
    const findings = ruleFindings(
      subject({
        submission: submission({ deliverableKey: 'clips' }),
        revision: revision([CUT], ['clip-1']),
        approved: [
          approved('trailer-earlier', 'trailer', 5),
          // This very work, approved: what counts is its revision here, not again.
          approved('submission-1', 'clips', 2),
        ],
      }),
    );
    expect(codes(findings)).toEqual(['incomplete', 'link_unchecked']);
    expect(findings[0]?.message).toBe(
      'This brings its deliverable to 2 of the 3 pieces it asks for.',
    );
  });

  it.each([
    // [task due, deliverable due, time zone, codes]
    ['2026-12-09', null, 'UTC', []],
    ['2026-12-08', null, 'UTC', ['past_task_due_date']],
    [null, '2026-12-08', 'UTC', ['past_deliverable_due_date']],
    ['2026-12-08', '2026-12-07', 'UTC', ['past_task_due_date', 'past_deliverable_due_date']],
    // 10:00 UTC is still 8 December in Pago Pago, 11 hours behind: on time there.
    ['2026-12-08', '2026-12-08', 'Pacific/Pago_Pago', []],
    // And already 9 December in Tokyo.
    ['2026-12-09', null, 'Asia/Tokyo', []],
  ] as const)(
    'warns of a first hand-in after the task is due on %s, or its deliverable on %s, in %s',
    (taskDue, deliverableDue, timezone, expected) => {
      const findings = ruleFindings(
        subject({
          task: { dueDate: taskDue },
          deliverables: [deliverable('trailer', { dueDate: deliverableDue })],
          timezone,
        }),
      );
      expect(codes(findings)).toEqual(expected);
      for (const finding of findings) expect(finding.severity).toBe('warning');
    },
  );

  it("names the day of the first hand-in and the date it missed, in the project's time zone", () => {
    const [late] = ruleFindings(
      subject({
        task: { dueDate: '2026-12-08' },
        timezone: 'Asia/Tokyo',
        submission: submission({ createdAt: new Date('2026-12-08T20:00:00.000Z') }),
      }),
    );
    expect(late?.message).toBe(
      "First handed in on 2026-12-09, after the task's due date, 2026-12-08.",
    );
  });

  it('notes each link, which Troupe never opens, by its place', () => {
    const findings = ruleFindings(
      subject({
        revision: revision([CUT, `${CUT}-alt`], []),
        deliverables: [deliverable('trailer', { quantity: 2 })],
      }),
    );
    expect(findings).toEqual(
      ['links.0', 'links.1'].map((target) => ({
        source: 'rules',
        severity: 'info',
        code: 'link_unchecked',
        message: 'Troupe never opens links: check this one yourself.',
        target,
      })),
    );
  });
});

describe('blockingCodes', () => {
  it("lists the rules' blocking codes once each, never an agent's", () => {
    const finding = (overrides: Partial<Finding>): Finding => ({
      source: 'rules',
      severity: 'blocking',
      code: 'deliverable_not_agreed',
      message: 'Blocked.',
      target: null,
      ...overrides,
    });
    expect(
      blockingCodes([
        finding({}),
        finding({ target: 'links.0' }),
        finding({ severity: 'warning', code: 'incomplete' }),
        finding({ source: 'agent', code: 'audio_clipping' }),
      ]),
    ).toEqual(['deliverable_not_agreed']);
    expect(blockingCodes([])).toEqual([]);
  });
});

describe('assertUnblocked', () => {
  it('holds approval of work with a blocking finding until it is escalated', () => {
    expect(() => {
      assertUnblocked(['deliverable_not_agreed'], false);
    }).toThrow(
      expect.objectContaining({
        kind: 'invalid_state',
        code: 'blocking_findings',
        details: { codes: ['deliverable_not_agreed'] },
      }),
    );
    expect(() => {
      assertUnblocked(['deliverable_not_agreed'], true);
    }).not.toThrow();
    expect(() => {
      assertUnblocked([], false);
    }).not.toThrow();
  });
});

describe('assertEscalatable', () => {
  const BLOCKED = ['deliverable_not_agreed'];

  it('lets its submitter escalate a revision with something blocking, once', () => {
    expect(() => {
      assertEscalatable({ status: 'open' }, BLOCKED, false);
    }).not.toThrow();
  });

  it.each([
    ['approved', BLOCKED, false, 'invalid_state', 'submission_closed'],
    ['withdrawn', BLOCKED, false, 'invalid_state', 'submission_closed'],
    ['changes_requested', BLOCKED, false, 'invalid_state', 'changes_requested'],
    ['open', BLOCKED, true, 'conflict', 'already_escalated'],
    ['open', [], false, 'invalid_state', 'nothing_to_escalate'],
  ] as const)(
    'refuses work that is %s, blocked by %j, escalated %s, with %s %s',
    (status: SubmissionStatus, blocking, escalated, kind, code) => {
      expect(() => {
        assertEscalatable({ status }, blocking, escalated);
      }).toThrow(expect.objectContaining({ kind, code }));
    },
  );
});

describe('newEscalation', () => {
  it("escalates the latest revision, as its submitter's", () => {
    expect(
      newEscalation(submission({ currentRevision: 3 }), ['deliverable_not_agreed'], HANDED_IN),
    ).toEqual({
      submissionId: 'submission-1',
      revision: 3,
      escalatedBy: 'grace',
      codes: ['deliverable_not_agreed'],
      createdAt: HANDED_IN,
    });
  });
});
