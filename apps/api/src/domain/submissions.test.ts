import { describe, expect, it } from 'vitest';
import type { Asset } from './assets.js';
import { Conflict, InvalidState, Validation } from './errors.js';
import {
  assertDeliveryFiles,
  assertSubmittable,
  changeReviewPolicy,
  defaultReviewPolicy,
  type Delivery,
  isActive,
  MAX_REVISION_FILES,
  MAX_REVISION_LINKS,
  MAX_REVISION_NOTE_LENGTH,
  MAX_REVISIONS,
  openSubmission,
  parseDelivery,
  revisedSubmission,
  SUBMISSION_STATUSES,
  type Submission,
  type SubmissionStatus,
  submitterOwnership,
  withdrawnSubmission,
} from './submissions.js';

const AT = new Date('2026-12-09T10:00:00.000Z');
const LATER = new Date('2026-12-10T10:00:00.000Z');
const FILE = '0190a5f0-0000-7000-8000-000000000001';
const OTHER_FILE = '0190a5f0-0000-7000-8000-000000000002';
const POST = 'https://www.youtube.com/watch?v=nightmarket';

/** The field errors a check refused with, as path and code. */
function refusal(run: () => unknown): { code: string; errors: [string, string][] } {
  try {
    run();
  } catch (error) {
    if (!(error instanceof Validation)) throw error;
    return {
      code: error.code,
      errors: error.fieldErrors.map(({ path, code }) => [path, code ?? '']),
    };
  }
  throw new Error('expected a refusal');
}

function submission(overrides: Partial<Submission> = {}): Submission {
  return {
    id: 'sub-1',
    projectId: 'film',
    taskId: 'task-1',
    deliverableKey: 'trailer',
    submittedBy: 'grace',
    status: 'open',
    currentRevision: 1,
    withdrawnReason: null,
    createdAt: AT,
    updatedAt: AT,
    version: 1,
    ...overrides,
  };
}

const delivery: Delivery = { note: 'The cut.', links: [POST], assetIds: [] };

describe('parseDelivery', () => {
  it('cleans the note and normalizes the links', () => {
    expect(
      parseDelivery({
        note: '  The cut for the trailer.\r\n\r\nCaptions burnt in.  ',
        links: ['  https://YouTube.com/watch?v=nightmarket ', ''],
        assetIds: [FILE],
      }),
    ).toEqual({
      note: 'The cut for the trailer.\n\nCaptions burnt in.',
      links: ['https://youtube.com/watch?v=nightmarket'],
      assetIds: [FILE],
    });
  });

  it('takes a blank or missing note as none, and a link alone or a file alone as proof', () => {
    expect(parseDelivery({ note: '   ', links: [POST] })).toEqual({
      note: null,
      links: [POST],
      assetIds: [],
    });
    expect(parseDelivery({ assetIds: [FILE] })).toEqual({
      note: null,
      links: [],
      assetIds: [FILE],
    });
  });

  it('accepts a video as a link', () => {
    expect(parseDelivery({ links: ['https://youtu.be/abc123'] }).links).toEqual([
      'https://youtu.be/abc123',
    ]);
  });

  it('asks for proof: a link or a file', () => {
    expect(refusal(() => parseDelivery({ note: 'Done!' }))).toEqual({
      code: 'submission_invalid',
      errors: [['links', 'proof_required']],
    });
    expect(refusal(() => parseDelivery({ links: ['  '], assetIds: [] })).errors).toEqual([
      ['links', 'proof_required'],
    ]);
  });

  it('refuses links that are not https, not links, too long or repeated', () => {
    expect(
      refusal(() =>
        parseDelivery({
          links: [
            'http://example.com/cut',
            'not a link',
            `https://example.com/${'a'.repeat(2_048)}`,
            POST,
            POST,
          ],
        }),
      ).errors,
    ).toEqual([
      ['links.0', 'url_not_https'],
      ['links.1', 'url_invalid'],
      ['links.2', 'url_too_long'],
      ['links.4', 'link_repeated'],
    ]);
  });

  it(`takes up to ${MAX_REVISION_LINKS} links and ${MAX_REVISION_FILES} files`, () => {
    const links = Array.from({ length: MAX_REVISION_LINKS }, (_, i) => `${POST}${i}`);
    const files = Array.from(
      { length: MAX_REVISION_FILES },
      (_, i) => `0190a5f0-0000-7000-8000-${String(i).padStart(12, '0')}`,
    );
    expect(parseDelivery({ links, assetIds: files }).links).toHaveLength(MAX_REVISION_LINKS);
    expect(
      refusal(() =>
        parseDelivery({ links: [...links, `${POST}x`], assetIds: [...files, OTHER_FILE] }),
      ).errors,
    ).toEqual([
      ['links', 'too_many_links'],
      ['assetIds', 'too_many_files'],
    ]);
  });

  it('refuses a file id that names nothing, or the same file twice', () => {
    expect(refusal(() => parseDelivery({ assetIds: ['cover.png', FILE, FILE] })).errors).toEqual([
      ['assetIds.0', 'file_not_found'],
      ['assetIds.2', 'file_repeated'],
    ]);
  });

  it(`takes a note of up to ${MAX_REVISION_NOTE_LENGTH} characters, emoji counting as one`, () => {
    const note = '🎬'.repeat(MAX_REVISION_NOTE_LENGTH);
    expect(parseDelivery({ note, links: [POST] }).note).toBe(note);
    expect(refusal(() => parseDelivery({ note: `${note}!`, links: [POST] })).errors).toEqual([
      ['note', 'note_too_long'],
    ]);
  });

  it('reports every rule broken at once', () => {
    expect(
      refusal(() =>
        parseDelivery({ note: 'x'.repeat(MAX_REVISION_NOTE_LENGTH + 1), links: ['http://a.b'] }),
      ).errors,
    ).toEqual([
      ['note', 'note_too_long'],
      ['links.0', 'url_not_https'],
    ]);
  });
});

describe('assertDeliveryFiles', () => {
  const file = (id: string, mediaType: 'image/png' | 'video/mp4' = 'image/png') =>
    ({
      id,
      kind: 'file',
      file: { name: 'cover.png', mediaType, size: 64, key: `projects/film/${id}` },
    }) satisfies Pick<Asset, 'id' | 'kind' | 'file'>;
  const link = (id: string) =>
    ({ id, kind: 'link', file: null }) satisfies Pick<Asset, 'id' | 'kind' | 'file'>;

  it("takes the project's complete files", () => {
    expect(() => assertDeliveryFiles([FILE], [file(FILE)], new Set())).not.toThrow();
  });

  it("refuses a link, a video, an upload not completed and what isn't the project's", () => {
    const pending = '0190a5f0-0000-7000-8000-000000000003';
    const missing = '0190a5f0-0000-7000-8000-000000000004';
    expect(
      refusal(() =>
        assertDeliveryFiles(
          [FILE, OTHER_FILE, pending, missing],
          [link(FILE), file(OTHER_FILE, 'video/mp4')],
          new Set([pending]),
        ),
      ),
    ).toEqual({
      code: 'submission_invalid',
      errors: [
        ['assetIds.0', 'not_a_file'],
        ['assetIds.1', 'video_file'],
        ['assetIds.2', 'file_incomplete'],
        ['assetIds.3', 'file_not_found'],
      ],
    });
  });
});

describe('assertSubmittable', () => {
  const task = { number: 12, status: 'in_progress' as const, requiresReview: true };

  it('takes a task that needs review, is not done and has nothing under way', () => {
    expect(() => assertSubmittable(task, null)).not.toThrow();
    expect(() => assertSubmittable({ ...task, status: 'blocked' }, null)).not.toThrow();
  });

  it('refuses a task that needs no review, or is done', () => {
    expect(() => assertSubmittable({ ...task, requiresReview: false }, null)).toThrow(
      expect.objectContaining({ code: 'review_not_required' }),
    );
    expect(() => assertSubmittable({ ...task, status: 'done' }, null)).toThrow(InvalidState);
    expect(() => assertSubmittable({ ...task, status: 'done' }, null)).toThrow(/T-12 is done/);
  });

  it('sends a task with work under way to its submission', () => {
    let refused: unknown;
    try {
      assertSubmittable(task, { id: 'sub-1' });
    } catch (error) {
      refused = error;
    }
    expect(refused).toBeInstanceOf(Conflict);
    expect(refused).toMatchObject({
      code: 'submission_exists',
      details: { submissionId: 'sub-1' },
    });
  });
});

describe('submissions', () => {
  it('open with their first revision, for the task’s deliverable', () => {
    const task = { id: 'task-1', projectId: 'film', deliverableKey: 'trailer' };
    expect(
      openSubmission(task, delivery, { id: 'sub-1', userId: 'grace', via: 'claude_code' }, AT),
    ).toEqual({
      submission: submission(),
      revision: {
        submissionId: 'sub-1',
        number: 1,
        note: 'The cut.',
        links: [POST],
        assetIds: [],
        via: 'claude_code',
        submittedAt: AT,
      },
    });
  });

  it('are under way while open or with changes asked for', () => {
    expect(SUBMISSION_STATUSES.filter((status) => isActive({ status }))).toEqual([
      'open',
      'changes_requested',
    ]);
  });

  /** What each status allows: a revision and a withdrawal while under way, nothing after. */
  const MACHINE: Record<
    SubmissionStatus,
    { readonly revise: boolean; readonly withdraw: boolean }
  > = {
    open: { revise: true, withdraw: true },
    changes_requested: { revise: true, withdraw: true },
    approved: { revise: false, withdraw: false },
    withdrawn: { revise: false, withdraw: false },
  };

  it.each(SUBMISSION_STATUSES)('from %s, revise and withdraw as the table says', (status) => {
    const current = submission({
      status,
      withdrawnReason: status === 'withdrawn' ? 'withdrawn' : null,
    });
    const revise = () =>
      revisedSubmission(current, { deliverableKey: 'trailer-v2' }, delivery, 'web', LATER);
    const withdraw = () => withdrawnSubmission(current, 'reassigned', LATER);
    if (MACHINE[status].revise) {
      expect(revise()).toEqual({
        submission: {
          ...current,
          deliverableKey: 'trailer-v2',
          status: 'open',
          currentRevision: 2,
          updatedAt: LATER,
          version: 2,
        },
        revision: {
          submissionId: 'sub-1',
          number: 2,
          note: 'The cut.',
          links: [POST],
          assetIds: [],
          via: 'web',
          submittedAt: LATER,
        },
      });
    } else {
      expect(revise).toThrow(expect.objectContaining({ code: 'submission_closed' }));
    }
    if (MACHINE[status].withdraw) {
      expect(withdraw()).toEqual({
        ...current,
        status: 'withdrawn',
        withdrawnReason: 'reassigned',
        updatedAt: LATER,
        version: 2,
      });
    } else {
      expect(withdraw).toThrow(expect.objectContaining({ code: 'submission_closed' }));
    }
  });

  it(`take up to ${MAX_REVISIONS} revisions`, () => {
    const almost = submission({ currentRevision: MAX_REVISIONS - 1 });
    const last = revisedSubmission(almost, { deliverableKey: null }, delivery, 'web', LATER);
    expect(last.revision.number).toBe(MAX_REVISIONS);
    expect(() =>
      revisedSubmission(last.submission, { deliverableKey: null }, delivery, 'web', LATER),
    ).toThrow(expect.objectContaining({ code: 'revision_limit' }));
  });

  it("are handed in by the task's assignee alone", () => {
    expect(submitterOwnership({ assigneeId: 'grace' })).toEqual({ createdBy: 'grace' });
    expect(submitterOwnership({ assigneeId: null })).toBeUndefined();
  });
});

describe('changeReviewPolicy', () => {
  const current = defaultReviewPolicy('film');

  it("starts as Troupe's own: one owner's approval, a sole owner may approve their own", () => {
    expect(current).toEqual({
      projectId: 'film',
      requiredOwnerApprovals: 1,
      allowSoleOwnerSelfApproval: true,
      updatedBy: null,
      updatedAt: null,
      version: 1,
    });
  });

  it('changes what is given, at the next version, and lists what changed', () => {
    expect(
      changeReviewPolicy(
        current,
        { requiredOwnerApprovals: 2, allowSoleOwnerSelfApproval: false },
        3,
        'ada',
        AT,
      ),
    ).toEqual({
      policy: {
        projectId: 'film',
        requiredOwnerApprovals: 2,
        allowSoleOwnerSelfApproval: false,
        updatedBy: 'ada',
        updatedAt: AT,
        version: 2,
      },
      fields: ['requiredOwnerApprovals', 'allowSoleOwnerSelfApproval'],
    });
  });

  it('changes nothing when nothing differs', () => {
    expect(changeReviewPolicy(current, { requiredOwnerApprovals: 1 }, 1, 'ada', AT)).toEqual({
      policy: current,
      fields: [],
    });
    expect(changeReviewPolicy(current, {}, 1, 'ada', AT).fields).toEqual([]);
  });

  it.each([0, -1, 1.5, 11])('refuses %s approvals', (required) => {
    expect(
      refusal(() =>
        changeReviewPolicy(current, { requiredOwnerApprovals: required }, 20, 'ada', AT),
      ),
    ).toEqual({
      code: 'review_policy_invalid',
      errors: [['requiredOwnerApprovals', 'approvals_invalid']],
    });
  });

  it('asks no more approvals than the project has owners', () => {
    const tooMany = () => changeReviewPolicy(current, { requiredOwnerApprovals: 2 }, 1, 'ada', AT);
    expect(refusal(tooMany).errors).toEqual([['requiredOwnerApprovals', 'more_than_owners']]);
    expect(tooMany).toThrow('The project has one owner: ask for one approval.');
    expect(() => changeReviewPolicy(current, { requiredOwnerApprovals: 3 }, 2, 'ada', AT)).toThrow(
      'The project has 2 owners: ask for at most 2 approvals.',
    );
  });
});
