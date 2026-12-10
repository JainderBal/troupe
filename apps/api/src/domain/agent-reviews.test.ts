import { describe, expect, it } from 'vitest';
import {
  type AgentFindingInput,
  type AgentReview,
  type AgentReviewInput,
  type AgentReviewRequest,
  assertAgentReviewable,
  assertRequestable,
  MAX_AGENT_FINDINGS,
  MAX_FINDING_MESSAGE_LENGTH,
  MAX_FINDING_TARGET_LENGTH,
  newAgentReview,
  parseAgentReview,
} from './agent-reviews.js';
import type { Validation } from './errors.js';
import type { SubmissionStatus } from './submissions.js';

const AT = new Date('2026-12-09T10:00:00.000Z');

const CLIPPING: AgentFindingInput = {
  severity: 'warning',
  code: 'audio_clipping',
  message: 'The audio clips at 0:42.',
  target: 'trailer.mp4',
};

const REQUEST: AgentReviewRequest = {
  id: 'request-1',
  submissionId: 'submission-1',
  requestedBy: 'grace',
  createdAt: AT,
};

/** Alan's Claude Code's review of revision 2. */
function posted(overrides: Partial<AgentReview> = {}): AgentReview {
  return {
    id: 'agent-review-1',
    submissionId: 'submission-1',
    revision: 2,
    reviewerId: 'alan',
    verdict: 'pass',
    findings: [],
    createdAt: AT,
    ...overrides,
  };
}

/** The validation error's field errors, as path and code. */
function problems(input: AgentReviewInput) {
  try {
    parseAgentReview(input);
  } catch (error) {
    expect(error).toMatchObject({ kind: 'validation', code: 'agent_review_invalid' });
    return (error as Validation).fieldErrors.map(({ path, code }) => [path, code]);
  }
  throw new Error('expected the review to be refused');
}

describe('parseAgentReview', () => {
  it('keeps a review with its findings, each from an agent, words cleaned', () => {
    expect(
      parseAgentReview({
        revision: 2,
        verdict: 'fail',
        findings: [
          { ...CLIPPING, message: '  The audio clips\r\nat 0:42.  ', target: ' trailer.mp4\n' },
          { severity: 'info', code: 'colour', message: 'Warm grade.' },
        ],
      }),
    ).toEqual({
      revision: 2,
      verdict: 'fail',
      findings: [
        {
          source: 'agent',
          severity: 'warning',
          code: 'audio_clipping',
          message: 'The audio clips\nat 0:42.',
          target: 'trailer.mp4',
        },
        { source: 'agent', severity: 'info', code: 'colour', message: 'Warm grade.', target: null },
      ],
    });
  });

  it('lets a passing review say nothing more', () => {
    expect(parseAgentReview({ revision: 1, verdict: 'pass' })).toEqual({
      revision: 1,
      verdict: 'pass',
      findings: [],
    });
  });

  const pass = (findings: AgentFindingInput[]): AgentReviewInput => ({
    revision: 1,
    verdict: 'pass',
    findings,
  });
  const badCodes = [
    'Audio',
    'audio-clipping',
    '_audio',
    'audio__clipping',
    '9lives',
    'a'.repeat(41),
  ];

  it.each([
    ['revision 0', { revision: 0, verdict: 'pass' }, [['revision', 'revision_invalid']]],
    ['revision 1.5', { revision: 1.5, verdict: 'pass' }, [['revision', 'revision_invalid']]],
    ['an unknown verdict', { revision: 1, verdict: 'maybe' }, [['verdict', 'verdict_invalid']]],
    [
      'a fail without findings',
      { revision: 1, verdict: 'fail' },
      [['findings', 'findings_required']],
    ],
    [
      'a fail with no finding',
      { revision: 1, verdict: 'fail', findings: [] },
      [['findings', 'findings_required']],
    ],
    [
      `${String(MAX_AGENT_FINDINGS + 1)} findings`,
      pass(Array.from({ length: MAX_AGENT_FINDINGS + 1 }, () => CLIPPING)),
      [['findings', 'findings_too_many']],
    ],
    [
      'an unknown severity',
      pass([{ ...CLIPPING, severity: 'fatal' as AgentFindingInput['severity'] }]),
      [['findings.0.severity', 'severity_invalid']],
    ],
    ...badCodes.map((code) => [
      `the code ${code.slice(0, 20)}`,
      pass([{ ...CLIPPING, code }]),
      [['findings.0.code', 'code_invalid']],
    ]),
    [
      'a blank message',
      pass([{ ...CLIPPING, message: ' \n ' }]),
      [['findings.0.message', 'message_required']],
    ],
    [
      'a message too long',
      pass([{ ...CLIPPING, message: 'a'.repeat(MAX_FINDING_MESSAGE_LENGTH + 1) }]),
      [['findings.0.message', 'message_too_long']],
    ],
    [
      'a target too long',
      pass([CLIPPING, { ...CLIPPING, target: 'a'.repeat(MAX_FINDING_TARGET_LENGTH + 1) }]),
      [['findings.1.target', 'target_too_long']],
    ],
    [
      'several problems at once',
      { revision: 0, verdict: 'fail', findings: [{ ...CLIPPING, code: 'X', message: '' }] },
      [
        ['revision', 'revision_invalid'],
        ['findings.0.code', 'code_invalid'],
        ['findings.0.message', 'message_required'],
      ],
    ],
  ] as [string, AgentReviewInput, string[][]][])('refuses %s', (_label, input, expected) => {
    expect(problems(input)).toEqual(expected);
  });

  it('takes codes of lowercase words and digits joined by underscores, up to 40 characters', () => {
    for (const code of ['clipping', 'audio_clipping', 'frame_rate_29', 'a'.repeat(40)]) {
      expect(
        parseAgentReview({ revision: 1, verdict: 'pass', findings: [{ ...CLIPPING, code }] })
          .findings[0]?.code,
      ).toBe(code);
    }
  });
});

describe('assertAgentReviewable', () => {
  /** Grace's work, open at revision 2. */
  const open = { status: 'open' as SubmissionStatus, currentRevision: 2, submittedBy: 'grace' };

  it("lets another member's Claude Code review the latest revision once it is asked for", () => {
    expect(() => {
      assertAgentReviewable(open, { revision: 2 }, 'alan', REQUEST, [
        posted({ revision: 1 }),
        posted({ reviewerId: 'linus' }),
      ]);
    }).not.toThrow();
  });

  it.each([
    [{ status: 'approved' }, 2, 'alan', REQUEST, [], 'invalid_state', 'submission_closed'],
    [{ status: 'withdrawn' }, 1, 'grace', null, [], 'invalid_state', 'submission_closed'],
    [{}, 1, 'alan', REQUEST, [], 'conflict', 'stale_revision'],
    [{ status: 'changes_requested' }, 2, 'alan', REQUEST, [], 'invalid_state', 'changes_requested'],
    [{}, 2, 'grace', REQUEST, [], 'forbidden', 'own_submission'],
    [{}, 2, 'alan', null, [], 'invalid_state', 'review_not_requested'],
    [{}, 2, 'alan', REQUEST, [posted()], 'conflict', 'already_reviewed'],
  ] as const)(
    'refuses %j at revision %i by %s with %s %s, checked in that order',
    (overrides, revision, reviewerId, request, reviews, kind, code) => {
      expect(() => {
        assertAgentReviewable(
          { ...open, ...overrides },
          { revision },
          reviewerId,
          request,
          reviews,
        );
      }).toThrow(expect.objectContaining({ kind, code }));
    },
  );

  it('says which revision is the latest', () => {
    expect(() => {
      assertAgentReviewable(open, { revision: 1 }, 'alan', REQUEST, []);
    }).toThrow(expect.objectContaining({ details: { currentRevision: 2 } }));
  });
});

describe('assertRequestable', () => {
  it.each([
    ['open', null],
    ['changes_requested', null],
    ['approved', 'submission_closed'],
    ['withdrawn', 'submission_closed'],
  ] as const)('takes requests for work that is %s, or refuses with %s', (status, code) => {
    const request = () => {
      assertRequestable({ status });
    };
    if (code === null) expect(request).not.toThrow();
    else expect(request).toThrow(expect.objectContaining({ kind: 'invalid_state', code }));
  });
});

describe('newAgentReview', () => {
  it("is the reviewer's, of the revision named", () => {
    const draft = parseAgentReview({ revision: 2, verdict: 'fail', findings: [CLIPPING] });
    expect(newAgentReview('agent-review-1', { id: 'submission-1' }, draft, 'alan', AT)).toEqual(
      posted({ verdict: 'fail', findings: draft.findings }),
    );
  });
});
