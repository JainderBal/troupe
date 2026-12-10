import {
  type Asset,
  assetInvalid,
  formatBytes,
  mediaGroupOf,
  pendingFile,
  type PlannedUpload,
  planUpload,
  type UploadInput,
} from './assets.js';
import { Conflict, type FieldError, InvalidState, NotFound, Quota, Validation } from './errors.js';
import { isDiscoverable } from './profiles.js';
import type { Role } from './roles.js';
import type { ActorChannel, User } from './users.js';
import { cleanText, textLength } from './text.js';
import { checkWebUrl } from './urls.js';

/**
 * Applications (#93): how someone who opened a project's page raises their hand for one of its
 * open roles, with their own video link, answers to the role's questions, and samples of their
 * work. The owners read them and pick the team (#94); the applicant sees only their own.
 */
export const APPLICATION_STATUSES = ['open', 'accepted', 'declined', 'withdrawn'] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

export const MAX_APPLICATION_VIDEO_URL_LENGTH = 2_048;
export const MAX_ANSWER_LENGTH = 2_000;
export const MAX_SAMPLE_LINKS = 5;
export const MAX_SAMPLE_LINK_LENGTH = 2_048;
export const MAX_APPLICATION_FILES = 5;
/** What one application's files may take in all: its uploads still waiting to go in it included. */
export const APPLICATION_FILES_BYTES = 50 * 1024 * 1024;
export const MAX_DECLINE_MESSAGE_LENGTH = 1_000;
/** How many applications one person may make in `APPLICATION_WINDOW_MS`, across projects. */
export const APPLICATIONS_PER_DAY = 10;
export const APPLICATION_WINDOW_MS = 24 * 60 * 60_000;
/** How long a file uploaded for an application may wait to go in one before it is removed. */
export const UNUSED_APPLICATION_FILE_TTL_MS = 24 * 60 * 60_000;

/**
 * How long a decided application is kept after its decision (#58): then it goes, with its files and
 * the owners' notes on it.
 */
export const DECIDED_APPLICATION_RETENTION_MS = 90 * 24 * 60 * 60_000;

export interface Application {
  readonly id: string;
  readonly projectId: string;
  readonly roleId: string;
  /** The user who applied. */
  readonly applicantId: string;
  /** An https link to their video: why they're interested and what they could do. Never fetched. */
  readonly videoUrl: string | null;
  /** One answer to each of the role's questions, in their order, as they were when applying. */
  readonly answers: readonly string[];
  /** https links to their work. */
  readonly sampleLinks: readonly string[];
  /** When the applicant confirmed they are 18 or older; null if they didn't. */
  readonly adultConfirmedAt: Date | null;
  /** The membership of the member whose link brought them, when it was a current member's. */
  readonly referredBy: string | null;
  readonly status: ApplicationStatus;
  /** What the owner who declined it wrote to the applicant, if anything. */
  readonly declineMessage: string | null;
  /** When it stopped being open: accepted, declined or withdrawn. */
  readonly decidedAt: Date | null;
  /** Who closed it: an owner, or the applicant withdrawing it. */
  readonly decidedBy: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly version: number;
}

/** What an applicant sends. */
export interface ApplicationInput {
  readonly roleId: string;
  readonly videoUrl?: string | null;
  readonly answers?: readonly string[];
  readonly sampleLinks?: readonly string[];
  /** Files they uploaded for this application (`planApplicationUpload`). */
  readonly assetIds?: readonly string[];
  /** That they are 18 or older: needed for an adults-only role. */
  readonly adultConfirmed?: boolean;
  /** The referral code of the member whose link brought them (`?ref=`). */
  readonly ref?: string | null;
}

/** An application as checked against its role: cleaned, and keeping every rule. */
export interface CheckedApplication {
  readonly videoUrl: string | null;
  readonly answers: readonly string[];
  readonly sampleLinks: readonly string[];
  readonly assetIds: readonly string[];
  readonly adultConfirmed: boolean;
}

export function applicationNotFound(): NotFound {
  return new NotFound('application_not_found', 'Application not found.');
}

/**
 * Checks what someone sends against the role they apply for, reporting every broken rule at
 * once.
 *
 * @throws Validation `application_invalid`, naming each field: `video_required`, a link's
 *   `url_too_long`, `url_invalid` or `url_not_https`, `answers_mismatch`, `answer_empty`,
 *   `answer_too_long`, `too_many_links`, `link_repeated`, `too_many_files`, `file_repeated` and
 *   `adult_confirmation_required`
 */
export function checkApplication(
  role: Pick<Role, 'questions' | 'videoRequired' | 'adultsOnly'>,
  input: Omit<ApplicationInput, 'roleId' | 'ref'>,
): CheckedApplication {
  const errors: FieldError[] = [];

  let videoUrl: string | null = null;
  const video = input.videoUrl?.trim() ?? '';
  if (video.length > 0) {
    const checked = checkWebUrl(video, MAX_APPLICATION_VIDEO_URL_LENGTH);
    if ('url' in checked) videoUrl = checked.url;
    else errors.push({ path: 'videoUrl', code: checked.code, message: checked.message });
  } else if (role.videoRequired) {
    errors.push({
      path: 'videoUrl',
      code: 'video_required',
      message: 'This role asks for a video: link to one that says why you want in.',
    });
  }

  const answers = (input.answers ?? []).map((answer) => cleanText(answer));
  if (answers.length !== role.questions.length) {
    errors.push({
      path: 'answers',
      code: 'answers_mismatch',
      message: `Answer each of the role's ${role.questions.length} questions, in order.`,
    });
  } else {
    answers.forEach((answer, index) => {
      if (answer.length === 0) {
        errors.push({ path: `answers.${index}`, code: 'answer_empty', message: 'Answer this.' });
      } else if (textLength(answer) > MAX_ANSWER_LENGTH) {
        errors.push({
          path: `answers.${index}`,
          code: 'answer_too_long',
          message: `An answer has at most ${MAX_ANSWER_LENGTH} characters.`,
        });
      }
    });
  }

  const sampleLinks: string[] = [];
  const links = (input.sampleLinks ?? []).map((link) => link.trim()).filter((link) => link !== '');
  if (links.length > MAX_SAMPLE_LINKS) {
    errors.push({
      path: 'sampleLinks',
      code: 'too_many_links',
      message: `Share up to ${MAX_SAMPLE_LINKS} links.`,
    });
  } else {
    links.forEach((link, index) => {
      const checked = checkWebUrl(link, MAX_SAMPLE_LINK_LENGTH);
      if (!('url' in checked)) {
        errors.push({ path: `sampleLinks.${index}`, code: checked.code, message: checked.message });
      } else if (sampleLinks.includes(checked.url)) {
        errors.push({
          path: `sampleLinks.${index}`,
          code: 'link_repeated',
          message: 'This link is there already.',
        });
      } else {
        sampleLinks.push(checked.url);
      }
    });
  }

  const assetIds = input.assetIds ?? [];
  if (assetIds.length > MAX_APPLICATION_FILES) {
    errors.push({
      path: 'assetIds',
      code: 'too_many_files',
      message: `An application holds up to ${MAX_APPLICATION_FILES} files.`,
    });
  } else {
    assetIds.forEach((id, index) => {
      if (assetIds.indexOf(id) !== index) {
        errors.push({
          path: `assetIds.${index}`,
          code: 'file_repeated',
          message: 'This file is there already.',
        });
      }
    });
  }

  const adultConfirmed = input.adultConfirmed === true;
  if (role.adultsOnly && !adultConfirmed) {
    errors.push({
      path: 'adultConfirmed',
      code: 'adult_confirmation_required',
      message: 'This role is for adults: confirm you are 18 or older.',
    });
  }

  if (errors.length > 0) {
    throw new Validation(
      'application_invalid',
      errors[0]?.message ?? 'Check the application.',
      errors,
    );
  }
  return { videoUrl, answers, sampleLinks, assetIds, adultConfirmed };
}

/** A new application, open from `now`. */
export function newApplication(
  checked: CheckedApplication,
  at: {
    readonly id: string;
    readonly projectId: string;
    readonly roleId: string;
    readonly applicantId: string;
    readonly referredBy: string | null;
    readonly now: Date;
  },
): Application {
  return {
    id: at.id,
    projectId: at.projectId,
    roleId: at.roleId,
    applicantId: at.applicantId,
    videoUrl: checked.videoUrl,
    answers: checked.answers,
    sampleLinks: checked.sampleLinks,
    adultConfirmedAt: checked.adultConfirmed ? at.now : null,
    referredBy: at.referredBy,
    status: 'open',
    declineMessage: null,
    decidedAt: null,
    decidedBy: null,
    createdAt: at.now,
    updatedAt: at.now,
    version: 1,
  };
}

function applicationClosed(): InvalidState {
  return new InvalidState('application_closed', 'This application is no longer open.');
}

/**
 * The application, withdrawn by its applicant; null when it is withdrawn already.
 *
 * @throws InvalidState `application_closed` once it was accepted or declined
 */
export function withdrawn(application: Application, now: Date): Application | null {
  if (application.status === 'withdrawn') return null;
  if (application.status !== 'open') throw applicationClosed();
  return closed(application, 'withdrawn', application.applicantId, now);
}

/**
 * The application, accepted by an owner (#94); null when it is accepted already.
 *
 * @throws InvalidState `application_closed` once it was declined or withdrawn
 */
export function accepted(application: Application, by: string, now: Date): Application | null {
  if (application.status === 'accepted') return null;
  if (application.status !== 'open') throw applicationClosed();
  return closed(application, 'accepted', by, now);
}

/**
 * The application, declined by an owner, with what they wrote to the applicant; null when it is
 * declined already.
 *
 * @throws Validation `decline_invalid` (`message_too_long`)
 * @throws InvalidState `application_closed` once it was accepted or withdrawn
 */
export function declined(
  application: Application,
  message: string | null | undefined,
  by: string,
  now: Date,
): Application | null {
  const text = cleanText(message ?? '');
  if (textLength(text) > MAX_DECLINE_MESSAGE_LENGTH) {
    const error = `A message has at most ${MAX_DECLINE_MESSAGE_LENGTH} characters.`;
    throw new Validation('decline_invalid', error, [
      { path: 'message', code: 'message_too_long', message: error },
    ]);
  }
  if (application.status === 'declined') return null;
  if (application.status !== 'open') throw applicationClosed();
  return {
    ...closed(application, 'declined', by, now),
    declineMessage: text.length === 0 ? null : text,
  };
}

function closed(
  application: Application,
  status: Exclude<ApplicationStatus, 'open'>,
  by: string,
  now: Date,
): Application {
  return {
    ...application,
    status,
    decidedAt: now,
    decidedBy: by,
    updatedAt: now,
    version: application.version + 1,
  };
}

/** Someone with an open application to the project applying again, for any of its roles. */
export function applicationExists(): Conflict {
  return new Conflict(
    'application_exists',
    'You have an open application to this project. Withdraw it to apply for another role.',
  );
}

/** A current member of the project applying to it. */
export function alreadyMember(): Conflict {
  return new Conflict('already_member', 'You are in this project already.');
}

/** An owner accepting someone who is in the project already, by an invitation say (#94). */
export function applicantInProject(): Conflict {
  return new Conflict('already_member', 'They are in this project already.');
}

/** An owner accepting someone whose account is gone (#94): nobody is left to join. */
export function applicantGone(): InvalidState {
  return new InvalidState('applicant_gone', 'The applicant deleted their account.');
}

/**
 * Refuses a person's next application while they have made `APPLICATIONS_PER_DAY` in the last
 * `APPLICATION_WINDOW_MS`, across projects, withdrawn ones included.
 *
 * @param recent when they made their applications in the window, in any order
 * @throws Quota `too_many_applications`, with how long until the oldest leaves the window
 */
export function assertMayApply(recent: readonly Date[], now: Date): void {
  if (recent.length < APPLICATIONS_PER_DAY) return;
  const oldest = Math.min(...recent.map((at) => at.getTime()));
  const wait = oldest + APPLICATION_WINDOW_MS - now.getTime();
  throw new Quota(
    'too_many_applications',
    `You can apply ${APPLICATIONS_PER_DAY} times a day. Try again later.`,
    Math.max(1, Math.ceil(wait / 1000)),
  );
}

// --- Files --------------------------------------------------------------------------------------

/**
 * Checks a file someone is about to upload for an application: anything a project keeps, but
 * never a video, which goes in as a link.
 *
 * @throws Validation `asset_invalid` (`video_not_allowed`, and what `planUpload` refuses)
 */
export function planApplicationUpload(input: UploadInput): PlannedUpload {
  const plan = planUpload(input);
  if (mediaGroupOf(plan.mediaType) === 'video') {
    throw assetInvalid([
      {
        path: 'contentType',
        code: 'video_not_allowed',
        message: 'Share your video as a link. An application holds other files.',
      },
    ]);
  }
  return plan;
}

/**
 * A file someone is uploading for an application to the project: theirs alone, never the
 * project's, until it goes in with their application, and gone after
 * `UNUSED_APPLICATION_FILE_TTL_MS` if it never does.
 */
export function pendingApplicationFile(
  upload: PlannedUpload,
  at: { readonly id: string; readonly projectId: string; readonly now: Date },
  by: { readonly userId: string; readonly via: ActorChannel },
): Asset {
  return { ...pendingFile(upload, at, by), scope: 'application' };
}

/**
 * Checks that each file an application names is one its applicant uploaded for an application to
 * the project, finished, and in no application yet.
 *
 * @param waiting the applicant's files for the project in no application yet
 * @throws Validation `application_invalid` (`file_not_found` or `file_incomplete`)
 */
export function assertApplicationFiles(
  assetIds: readonly string[],
  waiting: readonly Pick<Asset, 'id' | 'status'>[],
): void {
  const byId = new Map(waiting.map((file) => [file.id, file]));
  const errors: FieldError[] = [];
  assetIds.forEach((id, index) => {
    const file = byId.get(id);
    if (file === undefined) {
      errors.push({
        path: `assetIds.${index}`,
        code: 'file_not_found',
        message: 'This file is not one you uploaded for this application. Upload it again.',
      });
    } else if (file.status !== 'ready') {
      errors.push({
        path: `assetIds.${index}`,
        code: 'file_incomplete',
        message: 'Finish uploading this file first.',
      });
    }
  });
  if (errors.length > 0) {
    throw new Validation('application_invalid', errors[0]!.message, errors);
  }
}

/**
 * Refuses an upload that would take an applicant's files for a project past
 * `MAX_APPLICATION_FILES` or `APPLICATION_FILES_BYTES`.
 *
 * @param waiting the applicant's files for the project not yet in an application, uploading or not
 * @throws InvalidState `application_files_full`
 */
export function assertApplicationRoom(waiting: readonly { readonly size: number }[], size: number) {
  const used = waiting.reduce((sum, file) => sum + file.size, 0);
  if (waiting.length < MAX_APPLICATION_FILES && used + size <= APPLICATION_FILES_BYTES) return;
  throw new InvalidState(
    'application_files_full',
    `An application holds up to ${MAX_APPLICATION_FILES} files and ` +
      `${formatBytes(APPLICATION_FILES_BYTES)} in all.`,
    { details: { files: waiting.length, usedBytes: used, limitBytes: APPLICATION_FILES_BYTES } },
  );
}

// --- Who applied --------------------------------------------------------------------------------

/**
 * The applicant, as the project's owners see them on an application. Their name always; their
 * handle and picture only while the application is open, which is when the owners may see their
 * profile (#89).
 */
export interface Applicant {
  readonly id: string;
  readonly displayName: string;
  readonly handle: string | null;
  readonly avatarUrl: string | null;
}

export function applicantOf(user: User, application: Pick<Application, 'status'>): Applicant {
  const profileVisible = application.status === 'open' && isDiscoverable(user);
  return {
    id: user.id,
    displayName: user.displayName,
    handle: profileVisible ? user.handle : null,
    avatarUrl: profileVisible ? user.avatarUrl : null,
  };
}
