import { type Asset, mediaGroupOf } from './assets.js';
import { Conflict, type FieldError, InvalidState, NotFound, Validation } from './errors.js';
import { isUuid } from './ids.js';
import type { OwnedResource } from './policies.js';
import { type Task, taskRef } from './tasks.js';
import { cleanText, textLength } from './text.js';
import { checkWebUrl } from './urls.js';
import type { ActorChannel } from './users.js';
import { nextVersion } from './versioning.js';

/**
 * Deliveries (#33): each member makes their own part of the project, and hands it in as a
 * submission on the task it was made for. A submission is proof: links to the published or
 * unlisted piece, and small files. Troupe keeps no videos, so a video is delivered as a link.
 * Only a task that needs review takes one, and only its assignee hands it in, by hand or through
 * their own Claude Code. Owners review it (#34); a new revision answers what they asked to change.
 */
export const SUBMISSION_STATUSES = ['open', 'changes_requested', 'approved', 'withdrawn'] as const;
export type SubmissionStatus = (typeof SUBMISSION_STATUSES)[number];

/** A submission still under way: waiting for review, or for the changes asked of it. */
export const ACTIVE_SUBMISSION_STATUSES: readonly SubmissionStatus[] = [
  'open',
  'changes_requested',
];

/**
 * Why a submission was withdrawn: by its submitter or an owner, or by Troupe when its task went to
 * someone else, no longer needed review, or its submitter left the project.
 */
export const WITHDRAW_REASONS = [
  'withdrawn',
  'reassigned',
  'review_waived',
  'submitter_left',
] as const;
export type WithdrawReason = (typeof WITHDRAW_REASONS)[number];

export const MAX_REVISION_NOTE_LENGTH = 4_000;
export const MAX_REVISION_LINKS = 20;
export const MAX_REVISION_FILES = 20;
export const MAX_DELIVERY_LINK_LENGTH = 2_048;
/** Revisions a submission may have: more is a loop, not a review. */
export const MAX_REVISIONS = 50;

export interface Submission {
  readonly id: string;
  readonly projectId: string;
  readonly taskId: string;
  /**
   * The agreed deliverable its task works towards (#17), as of its latest revision, so what was
   * reviewed keeps the part it counts for (#34, #35) whatever happens to the task later.
   */
  readonly deliverableKey: string | null;
  /** The task's assignee, who handed it in: only they revise it. */
  readonly submittedBy: string;
  readonly status: SubmissionStatus;
  /** Its latest revision's number, from 1. */
  readonly currentRevision: number;
  /** Set exactly while it is withdrawn. */
  readonly withdrawnReason: WithdrawReason | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly version: number;
}

/** One handing-in of the work: the first, or one after it. Kept as it was handed in. */
export interface Revision {
  readonly submissionId: string;
  readonly number: number;
  /** Markdown, or null. */
  readonly note: string | null;
  /** https links, in the order given, never fetched. */
  readonly links: readonly string[];
  /** The project's files, in the order given. A file deleted since is left out when read. */
  readonly assetIds: readonly string[];
  /** In the web app, or through the submitter's own Claude Code. */
  readonly via: ActorChannel;
  readonly submittedAt: Date;
}

/** What a member hands in. */
export interface DeliveryInput {
  readonly note?: string | null;
  readonly links?: readonly string[] | null;
  readonly assetIds?: readonly string[] | null;
}

/** A delivery whose words and links are checked; its files are checked against the project. */
export interface Delivery {
  readonly note: string | null;
  readonly links: readonly string[];
  readonly assetIds: readonly string[];
}

/** Whether a submission is still under way. */
export function isActive(submission: Pick<Submission, 'status'>): boolean {
  return ACTIVE_SUBMISSION_STATUSES.includes(submission.status);
}

/**
 * Whom handing in a task's work belongs to under an `own` grant: its assignee alone, owners too.
 * A task nobody is assigned to is nobody's to hand in.
 */
export function submitterOwnership(task: Pick<Task, 'assigneeId'>): OwnedResource | undefined {
  return task.assigneeId === null ? undefined : { createdBy: task.assigneeId };
}

/**
 * Checks what a member hands in: the note, the links and which files, before the files themselves
 * are looked up. Every rule broken is reported at once.
 *
 * @throws Validation `submission_invalid`, naming each field with its code: `note_too_long`;
 *   `too_many_links`, `url_too_long`, `url_invalid` or `url_not_https`, `link_repeated`;
 *   `too_many_files`, `file_not_found` for an id that names none, `file_repeated`; and
 *   `proof_required` when there is neither a link nor a file
 */
export function parseDelivery(input: DeliveryInput): Delivery {
  const errors: FieldError[] = [];

  const written = input.note === undefined || input.note === null ? '' : cleanText(input.note);
  if (textLength(written) > MAX_REVISION_NOTE_LENGTH) {
    errors.push({
      path: 'note',
      code: 'note_too_long',
      message: `A note has at most ${MAX_REVISION_NOTE_LENGTH} characters.`,
    });
  }

  const links: string[] = [];
  const given = (input.links ?? []).map((link) => link.trim()).filter((link) => link !== '');
  if (given.length > MAX_REVISION_LINKS) {
    errors.push({
      path: 'links',
      code: 'too_many_links',
      message: `Hand in up to ${MAX_REVISION_LINKS} links.`,
    });
  } else {
    given.forEach((link, index) => {
      const checked = checkWebUrl(link, MAX_DELIVERY_LINK_LENGTH);
      if (!('url' in checked)) {
        errors.push({ path: `links.${index}`, code: checked.code, message: checked.message });
      } else if (links.includes(checked.url)) {
        errors.push({
          path: `links.${index}`,
          code: 'link_repeated',
          message: 'This link is there already.',
        });
      } else {
        links.push(checked.url);
      }
    });
  }

  const assetIds = [...(input.assetIds ?? [])];
  if (assetIds.length > MAX_REVISION_FILES) {
    errors.push({
      path: 'assetIds',
      code: 'too_many_files',
      message: `Hand in up to ${MAX_REVISION_FILES} files.`,
    });
  } else {
    assetIds.forEach((id, index) => {
      if (!isUuid(id)) {
        errors.push({ path: `assetIds.${index}`, ...fileNotFound });
      } else if (assetIds.indexOf(id) !== index) {
        errors.push({
          path: `assetIds.${index}`,
          code: 'file_repeated',
          message: 'This file is there already.',
        });
      }
    });
  }

  if (given.length === 0 && assetIds.length === 0) {
    errors.push({
      path: 'links',
      code: 'proof_required',
      message: 'Hand in the work: a link to it, such as its post, or a file.',
    });
  }

  if (errors.length > 0) throw submissionInvalid(errors);
  return { note: written === '' ? null : written, links, assetIds };
}

const fileNotFound = {
  code: 'file_not_found',
  message: "This isn't one of the project's files. Upload it first.",
} as const;

/**
 * Checks a delivery's files against what the project holds: each is one of its files, complete,
 * and not a video, which is delivered as a link.
 *
 * @param ready the project's ready files and links among the delivery's
 * @param pendingOwn which of the rest are the actor's own uploads not yet completed
 * @throws Validation `submission_invalid`, naming each file with its code: `file_not_found`,
 *   `file_incomplete`, `not_a_file` for a link, and `video_file`
 */
export function assertDeliveryFiles(
  assetIds: readonly string[],
  ready: readonly Pick<Asset, 'id' | 'kind' | 'file'>[],
  pendingOwn: ReadonlySet<string>,
): void {
  const byId = new Map(ready.map((asset) => [asset.id, asset]));
  const errors: FieldError[] = [];
  assetIds.forEach((id, index) => {
    const path = `assetIds.${index}`;
    const asset = byId.get(id);
    if (asset === undefined) {
      errors.push(
        pendingOwn.has(id)
          ? { path, code: 'file_incomplete', message: 'Finish uploading this file first.' }
          : { path, ...fileNotFound },
      );
    } else if (asset.kind !== 'file' || asset.file === null) {
      errors.push({
        path,
        code: 'not_a_file',
        message: "This is a link: hand in its address with the submission's links.",
      });
    } else if (mediaGroupOf(asset.file.mediaType) === 'video') {
      errors.push({
        path,
        code: 'video_file',
        message:
          'Troupe keeps no videos: hand in a link to it instead, such as its post or an unlisted ' +
          'YouTube video.',
      });
    }
  });
  if (errors.length > 0) throw submissionInvalid(errors);
}

/**
 * Refuses a task its work can't be handed in on: one that needs no review, is done already, or
 * has a submission under way, which takes a revision instead.
 *
 * @throws InvalidState `review_not_required` or `task_done`
 * @throws Conflict `submission_exists`, with the submission in `details.submissionId`
 */
export function assertSubmittable(
  task: Pick<Task, 'number' | 'status' | 'requiresReview'>,
  active: Pick<Submission, 'id'> | null,
): void {
  const ref = taskRef(task);
  if (!task.requiresReview) {
    throw new InvalidState(
      'review_not_required',
      `${ref} needs no review: move it to done once it is finished.`,
    );
  }
  if (task.status === 'done') {
    throw new InvalidState(
      'task_done',
      `${ref} is done already. Move it back first if there is more to hand in.`,
    );
  }
  if (active !== null) {
    throw new Conflict(
      'submission_exists',
      `${ref} has work handed in already: send a new revision of it instead.`,
      { details: { submissionId: active.id } },
    );
  }
}

/** A new submission of a task's work, open from `at`, with its first revision. */
export function openSubmission(
  task: Pick<Task, 'id' | 'projectId' | 'deliverableKey'>,
  delivery: Delivery,
  by: { readonly id: string; readonly userId: string; readonly via: ActorChannel },
  at: Date,
): { readonly submission: Submission; readonly revision: Revision } {
  return {
    submission: {
      id: by.id,
      projectId: task.projectId,
      taskId: task.id,
      deliverableKey: task.deliverableKey,
      submittedBy: by.userId,
      status: 'open',
      currentRevision: 1,
      withdrawnReason: null,
      createdAt: at,
      updatedAt: at,
      version: 1,
    },
    revision: newRevision(by.id, 1, delivery, by.via, at),
  };
}

/**
 * The submission with a new revision, open again for review, counting towards its task's
 * deliverable as it is now.
 *
 * @throws InvalidState `submission_closed` once approved or withdrawn; `revision_limit` past
 *   `MAX_REVISIONS`
 */
export function revisedSubmission(
  submission: Submission,
  task: Pick<Task, 'deliverableKey'>,
  delivery: Delivery,
  via: ActorChannel,
  at: Date,
): { readonly submission: Submission; readonly revision: Revision } {
  assertActive(submission);
  if (submission.currentRevision >= MAX_REVISIONS) {
    throw new InvalidState(
      'revision_limit',
      `A submission takes up to ${MAX_REVISIONS} revisions. Withdraw it and hand the work in ` +
        'again.',
    );
  }
  const number = submission.currentRevision + 1;
  return {
    submission: {
      ...submission,
      deliverableKey: task.deliverableKey,
      status: 'open',
      currentRevision: number,
      updatedAt: at,
      version: nextVersion(submission.version),
    },
    revision: newRevision(submission.id, number, delivery, via, at),
  };
}

/**
 * The submission, withdrawn.
 *
 * @throws InvalidState `submission_closed` once approved or withdrawn
 */
export function withdrawnSubmission(
  submission: Submission,
  reason: WithdrawReason,
  at: Date,
): Submission {
  assertActive(submission);
  return {
    ...submission,
    status: 'withdrawn',
    withdrawnReason: reason,
    updatedAt: at,
    version: nextVersion(submission.version),
  };
}

function newRevision(
  submissionId: string,
  number: number,
  delivery: Delivery,
  via: ActorChannel,
  at: Date,
): Revision {
  return {
    submissionId,
    number,
    note: delivery.note,
    links: delivery.links,
    assetIds: delivery.assetIds,
    via,
    submittedAt: at,
  };
}

function assertActive(submission: Submission): void {
  if (submission.status === 'approved') {
    throw new InvalidState('submission_closed', 'This submission was approved already.');
  }
  if (submission.status === 'withdrawn') {
    throw new InvalidState(
      'submission_closed',
      'This submission was withdrawn: hand the work in again instead.',
    );
  }
}

export function submissionNotFound(): NotFound {
  return new NotFound('submission_not_found', 'Submission not found.');
}

/**
 * How a project's deliveries are approved (#34): how many owners approve one, besides its
 * submitter, and whether a project's only owner may approve their own. Until its owners change
 * it, a project has Troupe's: one owner's approval, and a sole owner may approve their own; that
 * is version 1, and has no row.
 */
export interface ReviewPolicy {
  readonly projectId: string;
  readonly requiredOwnerApprovals: number;
  readonly allowSoleOwnerSelfApproval: boolean;
  /** Who changed it last, and when; null for Troupe's own. */
  readonly updatedBy: string | null;
  readonly updatedAt: Date | null;
  readonly version: number;
}

export const MAX_REQUIRED_OWNER_APPROVALS = 10;

/** What owners may change, in the order `review_policy.updated` lists them. */
export const REVIEW_POLICY_FIELDS = [
  'requiredOwnerApprovals',
  'allowSoleOwnerSelfApproval',
] as const;
export type ReviewPolicyField = (typeof REVIEW_POLICY_FIELDS)[number];

export type ReviewPolicyInput = Partial<Pick<ReviewPolicy, ReviewPolicyField>>;

export function defaultReviewPolicy(projectId: string): ReviewPolicy {
  return {
    projectId,
    requiredOwnerApprovals: 1,
    allowSoleOwnerSelfApproval: true,
    updatedBy: null,
    updatedAt: null,
    version: 1,
  };
}

/**
 * The policy with the owners' changes, at the next version, and which fields changed: none, and
 * it is as it was.
 *
 * @param owners how many owners the project has now: no more approvals can be asked for
 * @throws Validation `review_policy_invalid` (`approvals_invalid`, `more_than_owners`)
 */
export function changeReviewPolicy(
  current: ReviewPolicy,
  input: ReviewPolicyInput,
  owners: number,
  by: string,
  at: Date,
): { readonly policy: ReviewPolicy; readonly fields: readonly ReviewPolicyField[] } {
  const required = input.requiredOwnerApprovals;
  if (required !== undefined) {
    const error = approvalsError(required, owners);
    if (error !== null) {
      throw new Validation('review_policy_invalid', error.message, [
        { path: 'requiredOwnerApprovals', ...error },
      ]);
    }
  }
  const fields = REVIEW_POLICY_FIELDS.filter(
    (field) => input[field] !== undefined && input[field] !== current[field],
  );
  if (fields.length === 0) return { policy: current, fields };
  return {
    policy: {
      ...current,
      ...Object.fromEntries(fields.map((field) => [field, input[field]])),
      updatedBy: by,
      updatedAt: at,
      version: nextVersion(current.version),
    },
    fields,
  };
}

function approvalsError(
  required: number,
  owners: number,
): { readonly code: string; readonly message: string } | null {
  if (!Number.isInteger(required) || required < 1 || required > MAX_REQUIRED_OWNER_APPROVALS) {
    return {
      code: 'approvals_invalid',
      message: `Ask for 1 to ${MAX_REQUIRED_OWNER_APPROVALS} owners' approvals.`,
    };
  }
  if (required > owners) {
    return {
      code: 'more_than_owners',
      message:
        owners === 1
          ? 'The project has one owner: ask for one approval.'
          : `The project has ${owners} owners: ask for at most ${owners} approvals.`,
    };
  }
  return null;
}

function submissionInvalid(errors: readonly FieldError[]): Validation {
  return new Validation('submission_invalid', errors[0]?.message ?? 'Check what you hand in.', [
    ...errors,
  ]);
}
