import { describe, expect, it } from 'vitest';
import {
  type ApprovalRule,
  approvalRule,
  approvalsOf,
  approvedSubmission,
  type ApprovedDelivery,
  assertReviewable,
  changesRequestedSubmission,
  deliverableProgress,
  isApproved,
  MAX_REVIEW_COMMENT_LENGTH,
  newReview,
  parseReview,
  piecesOf,
  type Review,
  type ReviewInput,
} from './reviews.js';
import type { Revision, Submission } from './submissions.js';
import type { Deliverable } from './terms.js';

const AT = new Date('2026-12-09T10:00:00.000Z');
const minutes = (n: number) => new Date(AT.getTime() + n * 60_000);

/** Owners, or not, as each test says; Grace hands in the work unless a test says otherwise. */
const [ADA, ALAN, LINUS, GRACE] = ['ada', 'alan', 'linus', 'grace'];

function submission(overrides: Partial<Submission> = {}): Submission {
  return {
    id: 'submission-1',
    projectId: 'film',
    taskId: 'trailer',
    deliverableKey: 'trailer',
    submittedBy: GRACE,
    status: 'open',
    currentRevision: 2,
    withdrawnReason: null,
    createdAt: AT,
    updatedAt: minutes(5),
    version: 3,
    ...overrides,
  };
}

/** A review of revision 2, given `minute` minutes after the work was first handed in. */
function review(reviewerId: string, minute: number, overrides: Partial<Review> = {}): Review {
  return {
    id: `review-${String(minute).padStart(3, '0')}`,
    submissionId: 'submission-1',
    revision: 2,
    reviewerId,
    decision: 'approve',
    comment: null,
    selfApproval: false,
    createdAt: minutes(minute),
    ...overrides,
  };
}

/** The rule with three owners, two approvals asked for, and Grace, a member, as submitter. */
const TWO_OF_THREE: ApprovalRule = {
  approverIds: [ADA, ALAN, LINUS],
  required: 2,
  selfApproval: false,
};

function refusal(run: () => void): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return null;
}

describe('parseReview', () => {
  it('takes an approval with or without a comment, its words cleaned and trimmed', () => {
    expect(parseReview({ revision: 1, decision: 'approve' })).toEqual({
      revision: 1,
      decision: 'approve',
      comment: null,
    });
    expect(parseReview({ revision: 3, decision: 'approve', comment: '  ' })).toEqual({
      revision: 3,
      decision: 'approve',
      comment: null,
    });
    expect(
      parseReview({ revision: 2, decision: 'request_changes', comment: ' Tighten\r\nthe start. ' }),
    ).toEqual({ revision: 2, decision: 'request_changes', comment: 'Tighten\nthe start.' });
  });

  it('asks for a comment saying what to change, and reports every rule broken at once', () => {
    const errors = (input: ReviewInput) => refusal(() => parseReview(input));

    expect(errors({ revision: 1, decision: 'request_changes', comment: ' ' })).toMatchObject({
      kind: 'validation',
      code: 'review_invalid',
      message: 'Say what to change.',
      fieldErrors: [{ path: 'comment', code: 'comment_required' }],
    });
    expect(
      errors({
        revision: 0,
        decision: 'reject' as ReviewInput['decision'],
        comment: 'x'.repeat(MAX_REVIEW_COMMENT_LENGTH + 1),
      }),
    ).toMatchObject({
      fieldErrors: [
        { path: 'revision', code: 'revision_invalid' },
        { path: 'decision', code: 'decision_invalid' },
        { path: 'comment', code: 'comment_too_long' },
      ],
    });
    expect(errors({ revision: 1.5, decision: 'approve' })).toMatchObject({
      fieldErrors: [{ path: 'revision', code: 'revision_invalid' }],
    });
    // Characters as people count them: an emoji is one.
    expect(
      parseReview({
        revision: 1,
        decision: 'approve',
        comment: '🎬'.repeat(MAX_REVIEW_COMMENT_LENGTH),
      }).comment,
    ).toHaveLength(MAX_REVIEW_COMMENT_LENGTH * 2);
  });
});

describe('approvalRule', () => {
  it.each([
    {
      case: 'three owners, two asked, a member submits',
      owners: [ADA, ALAN, LINUS],
      submitter: GRACE,
      asked: 2,
      self: true,
      expected: { approverIds: [ADA, ALAN, LINUS], required: 2, selfApproval: false },
    },
    {
      case: 'three owners, two asked, an owner submits',
      owners: [ADA, ALAN, LINUS],
      submitter: ADA,
      asked: 2,
      self: true,
      expected: { approverIds: [ALAN, LINUS], required: 2, selfApproval: false },
    },
    {
      case: 'two owners, two asked, an owner submits: only the other is left',
      owners: [ADA, ALAN],
      submitter: ADA,
      asked: 2,
      self: true,
      expected: { approverIds: [ALAN], required: 1, selfApproval: false },
    },
    {
      case: 'three owners, more asked than there are',
      owners: [ADA, ALAN, LINUS],
      submitter: GRACE,
      asked: 5,
      self: false,
      expected: { approverIds: [ADA, ALAN, LINUS], required: 3, selfApproval: false },
    },
    {
      case: 'one owner, a member submits',
      owners: [ADA],
      submitter: GRACE,
      asked: 1,
      self: false,
      expected: { approverIds: [ADA], required: 1, selfApproval: false },
    },
    {
      case: 'the only owner submits, and may approve their own',
      owners: [ADA],
      submitter: ADA,
      asked: 1,
      self: true,
      expected: { approverIds: [ADA], required: 1, selfApproval: true },
    },
    {
      case: 'the only owner submits, and may not approve their own',
      owners: [ADA],
      submitter: ADA,
      asked: 1,
      self: false,
      expected: { approverIds: [], required: 1, selfApproval: false },
    },
  ])('$case', ({ owners, submitter, asked, self, expected }) => {
    const policy = { requiredOwnerApprovals: asked, allowSoleOwnerSelfApproval: self };

    expect(approvalRule(policy, owners, submitter)).toEqual(expected);
  });
});

describe('approvalsOf and isApproved', () => {
  it("counts each approver's approval of the latest revision once, in the order given", () => {
    const reviews = [
      review(LINUS, 9),
      review(ADA, 3, { revision: 1 }),
      review(ADA, 7),
      review(ALAN, 8, { decision: 'request_changes', comment: 'Shorter.' }),
      review(ADA, 10),
    ];

    expect(approvalsOf(TWO_OF_THREE, reviews, 2)).toEqual([ADA, LINUS]);
    expect(approvalsOf(TWO_OF_THREE, reviews, 1)).toEqual([ADA]);
    expect(approvalsOf(TWO_OF_THREE, reviews, 3)).toEqual([]);
  });

  it('counts only those whose approvals count now: an owner who stepped down no longer does', () => {
    const rule = approvalRule(
      { requiredOwnerApprovals: 2, allowSoleOwnerSelfApproval: true },
      [ADA, ALAN],
      GRACE,
    );

    expect(approvalsOf(rule, [review(LINUS, 1), review(ADA, 2)], 2)).toEqual([ADA]);
  });

  it('approves on the second distinct approval of two asked for, and never with nobody to', () => {
    const approved = (reviews: readonly Review[]) =>
      isApproved(TWO_OF_THREE, approvalsOf(TWO_OF_THREE, reviews, 2));

    expect(approved([])).toBe(false);
    expect(approved([review(ADA, 1)])).toBe(false);
    expect(approved([review(ADA, 1), review(ADA, 2)])).toBe(false);
    expect(approved([review(ADA, 1), review(ALAN, 2, { revision: 1 })])).toBe(false);
    expect(approved([review(ADA, 1), review(ALAN, 2)])).toBe(true);
    expect(approved([review(ADA, 1), review(ALAN, 2), review(LINUS, 3)])).toBe(true);

    const nobody: ApprovalRule = { approverIds: [], required: 1, selfApproval: false };
    expect(isApproved(nobody, [])).toBe(false);
  });
});

describe('assertReviewable', () => {
  const sole: ApprovalRule = { approverIds: [ADA], required: 1, selfApproval: true };
  const soleNoSelf: ApprovalRule = { approverIds: [], required: 1, selfApproval: false };
  const approve = { revision: 2, decision: 'approve' } as const;
  const changes = { revision: 2, decision: 'request_changes' } as const;
  const check = (
    reviewerId: string,
    request: { readonly revision: number; readonly decision: Review['decision'] },
    { of = submission(), rule = TWO_OF_THREE, reviews = [] as Review[] } = {},
  ) => refusal(() => assertReviewable(of, request, reviewerId, rule, reviews));

  it('takes an owner’s review of the latest revision while it is open', () => {
    expect(check(ADA, approve)).toBeNull();
    expect(check(ADA, changes)).toBeNull();
    // Another owner's approval, or their own earlier one of an older revision, is no bar.
    const reviews = [review(ALAN, 1), review(ADA, 2, { revision: 1 })];
    expect(check(ADA, approve, { reviews })).toBeNull();
    // Having approved, an owner may still ask for changes.
    expect(check(ADA, changes, { reviews: [review(ADA, 3)] })).toBeNull();
  });

  it('refuses work approved or withdrawn, and a revision waiting for changes', () => {
    expect(check(ADA, approve, { of: submission({ status: 'approved' }) })).toMatchObject({
      kind: 'invalid_state',
      code: 'submission_closed',
    });
    expect(
      check(ADA, approve, {
        of: submission({ status: 'withdrawn', withdrawnReason: 'withdrawn' }),
      }),
    ).toMatchObject({ kind: 'invalid_state', code: 'submission_closed' });
    expect(check(ADA, approve, { of: submission({ status: 'changes_requested' }) })).toMatchObject({
      kind: 'invalid_state',
      code: 'changes_requested',
    });
  });

  it('refuses any revision but the latest, saying which is', () => {
    for (const revision of [1, 3]) {
      expect(check(ADA, { revision, decision: 'approve' })).toMatchObject({
        kind: 'conflict',
        code: 'stale_revision',
        message: 'Revision 2 is the latest: review that one.',
        details: { currentRevision: 2 },
      });
    }
    // Stale comes first: a review of an older revision while changes are asked for says so.
    expect(
      check(
        ADA,
        { revision: 1, decision: 'approve' },
        {
          of: submission({ status: 'changes_requested' }),
        },
      ),
    ).toMatchObject({ code: 'stale_revision' });
  });

  it('refuses a second approval of the same revision by the same owner', () => {
    expect(check(ADA, approve, { reviews: [review(ADA, 1)] })).toMatchObject({
      kind: 'conflict',
      code: 'already_approved',
    });
  });

  it('refuses its submitter, unless they approve it as the only owner, as the policy allows', () => {
    const own = { of: submission({ submittedBy: ADA }) };
    expect(
      check(ADA, approve, { ...own, rule: { ...TWO_OF_THREE, approverIds: [ALAN, LINUS] } }),
    ).toMatchObject({
      kind: 'forbidden',
      code: 'own_submission',
      message: 'You handed this in, so another owner reviews it.',
    });
    expect(check(ADA, approve, { ...own, rule: sole })).toBeNull();
    expect(check(ADA, changes, { ...own, rule: sole })).toMatchObject({
      kind: 'forbidden',
      code: 'own_submission',
      message: 'You handed this in: hand in a new revision with your changes instead.',
    });
    expect(check(ADA, approve, { ...own, rule: soleNoSelf })).toMatchObject({
      kind: 'forbidden',
      code: 'self_approval_off',
    });
    expect(check(ADA, approve, { ...own, rule: sole, reviews: [review(ADA, 1)] })).toMatchObject({
      code: 'already_approved',
    });
  });
});

describe('a review and what it does', () => {
  it('flags an approval by the submitter as their own, and nothing else', () => {
    const of = submission({ submittedBy: ADA });

    expect(
      newReview('review-1', of, { revision: 2, decision: 'approve', comment: null }, ADA, AT),
    ).toEqual({
      id: 'review-1',
      submissionId: of.id,
      revision: 2,
      reviewerId: ADA,
      decision: 'approve',
      comment: null,
      selfApproval: true,
      createdAt: AT,
    });
    expect(
      newReview('review-2', of, { revision: 2, decision: 'approve', comment: 'Lovely.' }, ALAN, AT)
        .selfApproval,
    ).toBe(false);
    expect(
      newReview(
        'review-3',
        of,
        { revision: 2, decision: 'request_changes', comment: 'Hm.' },
        ADA,
        AT,
      ).selfApproval,
    ).toBe(false);
  });

  it('approves the work, or sends it back, at the next version', () => {
    const open = submission();

    expect(approvedSubmission(open, minutes(9))).toEqual({
      ...open,
      status: 'approved',
      updatedAt: minutes(9),
      version: 4,
    });
    expect(changesRequestedSubmission(open, minutes(9))).toEqual({
      ...open,
      status: 'changes_requested',
      updatedAt: minutes(9),
      version: 4,
    });
  });
});

describe('deliverableProgress', () => {
  const deliverable = (key: string, userId: string, quantity = 1): Deliverable => ({
    key,
    userId,
    description: `The ${key}`,
    quantity,
    dueDate: null,
  });
  const delivery = (
    key: string | null,
    submittedBy: string,
    { links = 1, files = 0 } = {},
  ): ApprovedDelivery => {
    const approved = submission({
      id: `submission-${key ?? 'none'}-${submittedBy}-${String(links)}-${String(files)}`,
      deliverableKey: key,
      submittedBy,
      status: 'approved',
    });
    const revision: Revision = {
      submissionId: approved.id,
      number: approved.currentRevision,
      note: null,
      links: Array.from({ length: links }, (_, i) => `https://youtu.be/cut-${String(i)}`),
      assetIds: Array.from({ length: files }, (_, i) => `file-${String(i)}`),
      via: 'web',
      submittedAt: AT,
    };
    return { submission: approved, revision };
  };

  it('counts each link and file of approved work towards its deliverable, whoever handed it in', () => {
    const trailer = deliverable('trailer', GRACE);
    const clips = deliverable('clips', GRACE, 3);
    const poster = deliverable('poster', ALAN);
    const forTrailer = delivery('trailer', GRACE);
    const someClips = delivery('clips', GRACE, { links: 1, files: 1 });
    // Ada finished one of Grace's clips in her place.
    const oneMore = delivery('clips', ADA);
    const elsewhere = delivery('teaser', GRACE);
    const unlinked = delivery(null, GRACE);

    expect(
      deliverableProgress(
        [trailer, poster, clips],
        [forTrailer, someClips, oneMore, elsewhere, unlinked],
      ),
    ).toEqual([
      {
        userId: GRACE,
        complete: true,
        deliverables: [
          { deliverable: trailer, delivered: 1, complete: true, approved: [forTrailer] },
          { deliverable: clips, delivered: 3, complete: true, approved: [someClips, oneMore] },
        ],
      },
      {
        userId: ALAN,
        complete: false,
        deliverables: [{ deliverable: poster, delivered: 0, complete: false, approved: [] }],
      },
    ]);
    expect(deliverableProgress([], [forTrailer])).toEqual([]);
  });

  it('counts the pieces of a revision', () => {
    expect(piecesOf({ links: ['https://youtu.be/cut'], assetIds: ['a', 'b'] })).toBe(3);
  });
});
