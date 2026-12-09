import { describe, expect, it } from 'vitest';
import {
  accepted,
  alreadyMember,
  applicantOf,
  type Application,
  APPLICATION_FILES_BYTES,
  APPLICATION_WINDOW_MS,
  applicationExists,
  applicationNotFound,
  APPLICATIONS_PER_DAY,
  assertApplicationFiles,
  assertApplicationRoom,
  assertMayApply,
  checkApplication,
  declined,
  MAX_ANSWER_LENGTH,
  MAX_APPLICATION_FILES,
  MAX_DECLINE_MESSAGE_LENGTH,
  MAX_SAMPLE_LINKS,
  newApplication,
  pendingApplicationFile,
  planApplicationUpload,
  withdrawn,
} from './applications.js';
import { pendingFile } from './assets.js';
import { type DomainError, InvalidState, Quota, Validation } from './errors.js';

const AT = new Date('2026-03-01T09:00:00.000Z');
const LATER = new Date('2026-03-02T09:00:00.000Z');
const VIDEO = 'https://www.youtube.com/watch?v=why';

/** A role that asks for nothing: no video, no questions, open to anyone. */
const PLAIN = { questions: [], videoRequired: false, adultsOnly: false } as const;
/** A role that asks for everything. */
const STRICT = {
  questions: ['What have you cut before?', 'When can you start?'],
  videoRequired: true,
  adultsOnly: true,
} as const;

/** The codes of the fields `check` refuses, by path; nothing when it passes. */
function refusals(check: () => unknown): Record<string, string | undefined> {
  try {
    check();
    return {};
  } catch (error) {
    expect(error).toBeInstanceOf(Validation);
    expect(error).toMatchObject({ code: 'application_invalid' });
    return Object.fromEntries((error as Validation).fieldErrors.map((e) => [e.path, e.code]));
  }
}

function application(overrides: Partial<Application> = {}): Application {
  return {
    ...newApplication(checkApplication(PLAIN, {}), {
      id: 'application-1',
      projectId: 'project-1',
      roleId: 'role-1',
      applicantId: 'grace',
      referredBy: null,
      now: AT,
    }),
    ...overrides,
  };
}

describe('checkApplication', () => {
  it('takes an application to a role that asks for nothing, empty', () => {
    expect(checkApplication(PLAIN, {})).toEqual({
      videoUrl: null,
      answers: [],
      sampleLinks: [],
      assetIds: [],
      adultConfirmed: false,
    });
  });

  it('cleans what it keeps: links normalized, answers trimmed with their line breaks', () => {
    const checked = checkApplication(STRICT, {
      videoUrl: '  https://WWW.YouTube.com/watch?v=why ',
      answers: ['  A music video,\r\nand a short. ', 'Monday'],
      sampleLinks: ['https://Vimeo.com/1', '', '  '],
      assetIds: ['file-1'],
      adultConfirmed: true,
    });
    expect(checked).toEqual({
      videoUrl: 'https://www.youtube.com/watch?v=why',
      answers: ['A music video,\nand a short.', 'Monday'],
      sampleLinks: ['https://vimeo.com/1'],
      assetIds: ['file-1'],
      adultConfirmed: true,
    });
  });

  it.each([
    ['no video for a role that asks for one', STRICT, {}, 'videoUrl', 'video_required'],
    ['a blank video link', STRICT, { videoUrl: '  ' }, 'videoUrl', 'video_required'],
    ['a video over http', PLAIN, { videoUrl: 'http://example.com/v' }, 'videoUrl', 'url_not_https'],
    ['a video link that is no link', PLAIN, { videoUrl: 'my video' }, 'videoUrl', 'url_invalid'],
    [
      'a video link that is too long',
      PLAIN,
      { videoUrl: `https://example.com/${'v'.repeat(2_048)}` },
      'videoUrl',
      'url_too_long',
    ],
    ['too few answers', STRICT, { answers: ['One'] }, 'answers', 'answers_mismatch'],
    [
      'answers to a role with no questions',
      PLAIN,
      { answers: ['Hi'] },
      'answers',
      'answers_mismatch',
    ],
    ['an empty answer', STRICT, { answers: ['One', ' \n '] }, 'answers.1', 'answer_empty'],
    [
      'an answer that is too long',
      STRICT,
      { answers: ['x'.repeat(MAX_ANSWER_LENGTH + 1), 'Two'] },
      'answers.0',
      'answer_too_long',
    ],
    [
      'too many sample links',
      PLAIN,
      { sampleLinks: Array.from({ length: MAX_SAMPLE_LINKS + 1 }, (_, n) => `https://a.com/${n}`) },
      'sampleLinks',
      'too_many_links',
    ],
    [
      'a sample link over http',
      PLAIN,
      { sampleLinks: ['http://a.com'] },
      'sampleLinks.0',
      'url_not_https',
    ],
    [
      'a sample link twice, written two ways',
      PLAIN,
      { sampleLinks: ['https://a.com/x', 'https://A.com/x'] },
      'sampleLinks.1',
      'link_repeated',
    ],
    [
      'too many files',
      PLAIN,
      { assetIds: Array.from({ length: MAX_APPLICATION_FILES + 1 }, (_, n) => `file-${n}`) },
      'assetIds',
      'too_many_files',
    ],
    ['a file twice', PLAIN, { assetIds: ['file-1', 'file-1'] }, 'assetIds.1', 'file_repeated'],
    [
      'no 18+ confirmation for an adults-only role',
      { ...PLAIN, adultsOnly: true },
      { adultConfirmed: false },
      'adultConfirmed',
      'adult_confirmation_required',
    ],
  ])('refuses %s', (_name, role, input, path, code) => {
    expect(refusals(() => checkApplication(role, input))).toMatchObject({ [path]: code });
  });

  it('reports every broken rule at once', () => {
    expect(refusals(() => checkApplication(STRICT, { answers: [] }))).toEqual({
      videoUrl: 'video_required',
      answers: 'answers_mismatch',
      adultConfirmed: 'adult_confirmation_required',
    });
  });

  it('takes the most of everything', () => {
    const checked = checkApplication(STRICT, {
      videoUrl: VIDEO,
      answers: ['x'.repeat(MAX_ANSWER_LENGTH), 'y'],
      sampleLinks: Array.from({ length: MAX_SAMPLE_LINKS }, (_, n) => `https://a.com/${n}`),
      assetIds: Array.from({ length: MAX_APPLICATION_FILES }, (_, n) => `file-${n}`),
      adultConfirmed: true,
    });
    expect(checked.sampleLinks).toHaveLength(MAX_SAMPLE_LINKS);
    expect(checked.assetIds).toHaveLength(MAX_APPLICATION_FILES);
  });
});

describe('newApplication', () => {
  it('is open, at its first version, crediting the member who brought the applicant', () => {
    const checked = checkApplication(STRICT, {
      videoUrl: VIDEO,
      answers: ['A short', 'Monday'],
      adultConfirmed: true,
    });
    expect(
      newApplication(checked, {
        id: 'application-1',
        projectId: 'project-1',
        roleId: 'role-1',
        applicantId: 'grace',
        referredBy: 'membership-linus',
        now: AT,
      }),
    ).toEqual({
      id: 'application-1',
      projectId: 'project-1',
      roleId: 'role-1',
      applicantId: 'grace',
      videoUrl: VIDEO,
      answers: ['A short', 'Monday'],
      sampleLinks: [],
      adultConfirmedAt: AT,
      referredBy: 'membership-linus',
      status: 'open',
      declineMessage: null,
      decidedAt: null,
      decidedBy: null,
      createdAt: AT,
      updatedAt: AT,
      version: 1,
    });
  });

  it('records no 18+ confirmation the applicant did not give', () => {
    expect(application().adultConfirmedAt).toBeNull();
  });
});

describe('withdrawn', () => {
  it('closes an open application, by its applicant', () => {
    expect(withdrawn(application(), LATER)).toMatchObject({
      status: 'withdrawn',
      decidedAt: LATER,
      decidedBy: 'grace',
      updatedAt: LATER,
      version: 2,
    });
  });

  it('changes nothing once withdrawn, and refuses one decided', () => {
    expect(withdrawn(application({ status: 'withdrawn' }), LATER)).toBeNull();
    for (const status of ['accepted', 'declined'] as const) {
      expect(() => withdrawn(application({ status }), LATER)).toThrow(
        expect.objectContaining({ code: 'application_closed' }) as unknown,
      );
    }
  });
});

describe('accepted', () => {
  it('closes an open application, by the owner who accepted it (#94)', () => {
    expect(accepted(application(), 'ada', LATER)).toMatchObject({
      status: 'accepted',
      declineMessage: null,
      decidedAt: LATER,
      decidedBy: 'ada',
      updatedAt: LATER,
      version: 2,
    });
  });

  it('changes nothing once accepted, and refuses one declined or withdrawn', () => {
    expect(accepted(application({ status: 'accepted' }), 'ada', LATER)).toBeNull();
    for (const status of ['declined', 'withdrawn'] as const) {
      expect(() => accepted(application({ status }), 'ada', LATER)).toThrow(
        expect.objectContaining({ code: 'application_closed' }) as unknown,
      );
    }
  });
});

describe('declined', () => {
  it('closes an open application, keeping what the owner wrote', () => {
    expect(declined(application(), '  Thanks!\r\nNot this time. ', 'ada', LATER)).toMatchObject({
      status: 'declined',
      declineMessage: 'Thanks!\nNot this time.',
      decidedAt: LATER,
      decidedBy: 'ada',
      version: 2,
    });
    expect(declined(application(), ' ', 'ada', LATER)?.declineMessage).toBeNull();
    expect(declined(application(), undefined, 'ada', LATER)?.declineMessage).toBeNull();
  });

  it('changes nothing once declined, and refuses one withdrawn or accepted', () => {
    expect(declined(application({ status: 'declined' }), 'Again', 'ada', LATER)).toBeNull();
    for (const status of ['accepted', 'withdrawn'] as const) {
      const error = (() => {
        try {
          return declined(application({ status }), null, 'ada', LATER);
        } catch (caught) {
          return caught;
        }
      })();
      expect(error).toBeInstanceOf(InvalidState);
      expect(error).toMatchObject({ code: 'application_closed' });
    }
  });

  it('refuses a message that is too long', () => {
    const long = 'x'.repeat(MAX_DECLINE_MESSAGE_LENGTH + 1);
    expect(() => declined(application(), long, 'ada', LATER)).toThrow(Validation);
    expect(() => declined(application(), long, 'ada', LATER)).toThrow(
      expect.objectContaining({ code: 'decline_invalid' }) as unknown,
    );
    expect(declined(application(), long.slice(1), 'ada', LATER)).not.toBeNull();
  });
});

describe('assertMayApply', () => {
  const hoursAgo = (hours: number) => new Date(AT.getTime() - hours * 60 * 60_000);

  it(`lets a person make ${APPLICATIONS_PER_DAY} applications in a day`, () => {
    const recent = Array.from({ length: APPLICATIONS_PER_DAY - 1 }, (_, n) => hoursAgo(n));
    expect(() => {
      assertMayApply(recent, AT);
    }).not.toThrow();
  });

  it('then says how long until the oldest leaves the window', () => {
    const recent = Array.from({ length: APPLICATIONS_PER_DAY }, (_, n) => hoursAgo(n + 1));
    let error: unknown;
    try {
      assertMayApply(recent, AT);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(Quota);
    // The oldest was ten hours ago, so it leaves the day's window in fourteen.
    expect(error).toMatchObject({
      code: 'too_many_applications',
      retryAfterSeconds: APPLICATION_WINDOW_MS / 1000 - 10 * 60 * 60,
    });
  });
});

describe('application files', () => {
  it('takes what a project keeps, but no video', () => {
    expect(planApplicationUpload({ filename: 'reel.pdf', size: 1_000 })).toMatchObject({
      mediaType: 'application/pdf',
    });
    for (const [filename, contentType] of [
      ['reel.mp4', 'video/mp4'],
      ['reel.mov', null],
      ['reel.webm', 'application/octet-stream'],
    ] as const) {
      expect(() => planApplicationUpload({ filename, contentType, size: 1_000 })).toThrow(
        expect.objectContaining({
          code: 'asset_invalid',
          fieldErrors: [expect.objectContaining({ code: 'video_not_allowed' })],
        }) as unknown,
      );
    }
    expect(() => planApplicationUpload({ filename: 'tool.exe', size: 1_000 })).toThrow(
      expect.objectContaining({
        fieldErrors: [expect.objectContaining({ code: 'type_not_allowed' })],
      }) as unknown,
    );
  });

  it(`holds ${MAX_APPLICATION_FILES} files and 50 MB for one application`, () => {
    const four = Array.from({ length: MAX_APPLICATION_FILES - 1 }, () => ({ size: 1_000 }));
    expect(() => {
      assertApplicationRoom(four, 1_000);
    }).not.toThrow();
    expect(() => {
      assertApplicationRoom([...four, { size: 1_000 }], 1);
    }).toThrow(expect.objectContaining({ code: 'application_files_full' }) as unknown);
    expect(() => {
      assertApplicationRoom([{ size: APPLICATION_FILES_BYTES - 10 }], 10);
    }).not.toThrow();
    expect(() => {
      assertApplicationRoom([{ size: APPLICATION_FILES_BYTES - 10 }], 11);
    }).toThrow(InvalidState);
  });
});

describe('application files waiting to go in', () => {
  const upload = planApplicationUpload({ filename: 'reel.pdf', size: 1_000 });
  const at = { id: 'asset-1', projectId: 'project-1', now: AT };
  const by = { userId: 'grace', via: 'web' } as const;

  it('are the applicant’s, uploaded as a project’s files are, in the application scope', () => {
    expect(pendingApplicationFile(upload, at, by)).toEqual({
      ...pendingFile(upload, at, by),
      scope: 'application',
      applicationId: null,
    });
  });

  it('go in an application only finished, and only when they are the applicant’s', () => {
    const waiting = [
      { id: 'ready', status: 'ready' },
      { id: 'uploading', status: 'pending' },
    ] as const;
    expect(() => {
      assertApplicationFiles(['ready'], waiting);
    }).not.toThrow();
    expect(() => {
      assertApplicationFiles([], []);
    }).not.toThrow();
    expect(
      refusals(() => {
        assertApplicationFiles(['ready', 'uploading', 'someone-elses'], waiting);
      }),
    ).toEqual({ 'assetIds.1': 'file_incomplete', 'assetIds.2': 'file_not_found' });
  });
});

describe('applicantOf', () => {
  const grace = {
    id: 'grace',
    displayName: 'Grace',
    handle: 'grace',
    avatarUrl: 'https://img.example.com/grace.png',
    deletedAt: null,
  } as Parameters<typeof applicantOf>[0];

  it('shows the owners who applied, their handle and picture while the application is open', () => {
    expect(applicantOf(grace, { status: 'open' })).toEqual({
      id: 'grace',
      displayName: 'Grace',
      handle: 'grace',
      avatarUrl: 'https://img.example.com/grace.png',
    });
  });

  it.each(['declined', 'withdrawn', 'accepted'] as const)(
    'shows only their name once the application is %s',
    (status) => {
      expect(applicantOf(grace, { status })).toEqual({
        id: 'grace',
        displayName: 'Grace',
        handle: null,
        avatarUrl: null,
      });
    },
  );

  it('shows only the name of someone without a handle, or deleted', () => {
    for (const person of [
      { ...grace, handle: null },
      { ...grace, deletedAt: AT },
    ]) {
      expect(applicantOf(person, { status: 'open' })).toMatchObject({
        handle: null,
        avatarUrl: null,
      });
    }
  });
});

describe('application errors', () => {
  it.each([
    [applicationNotFound(), 'not_found', 'application_not_found'],
    [applicationExists(), 'conflict', 'application_exists'],
    [alreadyMember(), 'conflict', 'already_member'],
  ])('%s', (error: DomainError, kind, code) => {
    expect(error).toMatchObject({ kind, code });
  });
});
