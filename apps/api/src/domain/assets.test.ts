import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  assertRoomFor,
  assertUploadOpen,
  assetKey,
  assetOwnership,
  attachmentDisposition,
  checkLink,
  contentMatches,
  downloadContentType,
  fileName,
  formatBytes,
  linkTitle,
  MAX_ASSET_TITLE_LENGTH,
  MAX_FILE_BYTES,
  MAX_FILENAME_LENGTH,
  MAX_LINK_LENGTH,
  MEDIA_TYPE_NAMES,
  MEDIA_TYPES,
  type MediaType,
  mediaTypeOf,
  mediaTypeOfName,
  newLink,
  PENDING_UPLOAD_TTL_MS,
  pendingFile,
  planUpload,
  PROJECT_STORAGE_BYTES,
  readyFile,
  uploadMismatch,
  uploadMismatches,
} from './assets.js';
import { DomainError, InvalidState, Validation } from './errors.js';
import { cleanLine } from './text.js';

const AT = new Date('2026-03-01T09:00:00.000Z');
const PROJECT = '00000000-0000-7000-8000-0000000000aa';
const ASSET = '00000000-0000-7000-8000-000000000050';
const ADA = '00000000-0000-7000-8000-000000000002';

/** The error it threw, or a failure if it did not throw. */
function thrown(work: () => unknown): DomainError {
  try {
    work();
  } catch (error) {
    if (error instanceof DomainError) return error;
    throw error;
  }
  throw new Error('Expected an error.');
}

function fieldErrorsOf(work: () => unknown) {
  const error = thrown(work);
  expect(error).toBeInstanceOf(Validation);
  return { code: error.code, fieldErrors: (error as Validation).fieldErrors };
}

const bytes = (...values: number[]) => Uint8Array.from(values);
const ascii = (text: string) => new TextEncoder().encode(text);
const concat = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((part) => [...part]));

/** The first bytes of a real file of each type. */
const SAMPLES: Record<MediaType, Uint8Array> = {
  'image/png': bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d),
  'image/jpeg': bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46),
  'image/gif': ascii('GIF89a\x01\x00'),
  'image/webp': concat(ascii('RIFF'), bytes(0x24, 0, 0, 0), ascii('WEBPVP8 ')),
  'application/pdf': ascii('%PDF-1.7\n%'),
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': bytes(
    0x50,
    0x4b,
    0x03,
    0x04,
    0x14,
  ),
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': bytes(
    0x50,
    0x4b,
    0x03,
    0x04,
    0x14,
  ),
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': bytes(
    0x50,
    0x4b,
    0x03,
    0x04,
    0x14,
  ),
  'text/plain': ascii('Shot list\n1. Intro — 0:00\n'),
  'text/markdown': ascii('# Guide\n\nUse **these** settings.'),
  'text/csv': ascii('date,views\n2026-03-01,1200\n'),
  'text/vtt': ascii('WEBVTT\n\n00:00.000 --> 00:02.000\nHello'),
  'application/x-subrip': ascii('1\n00:00:00,000 --> 00:00:02,000\nHello\n'),
  'audio/mpeg': concat(ascii('ID3'), bytes(4, 0, 0, 0, 0, 0, 0)),
  'audio/wav': concat(ascii('RIFF'), bytes(0x24, 0, 0, 0), ascii('WAVEfmt ')),
  'audio/mp4': concat(bytes(0, 0, 0, 0x20), ascii('ftypM4A ')),
  'video/mp4': concat(bytes(0, 0, 0, 0x18), ascii('ftypmp42')),
  'video/quicktime': concat(bytes(0, 0, 0, 0x14), ascii('ftypqt  ')),
  'video/webm': bytes(0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86),
  'application/zip': bytes(0x50, 0x4b, 0x03, 0x04, 0x0a, 0, 0, 0),
};

describe('media types', () => {
  it('reads a content type without its parameters or case, and the other names of a type', () => {
    expect(mediaTypeOf('image/png')).toBe('image/png');
    expect(mediaTypeOf(' Text/Plain; charset=UTF-8 ')).toBe('text/plain');
    expect(mediaTypeOf('image/jpg')).toBe('image/jpeg');
    expect(mediaTypeOf('audio/x-m4a')).toBe('audio/mp4');
    expect(mediaTypeOf('application/x-zip-compressed')).toBe('application/zip');
  });

  it('keeps out types a browser would run, and anything unknown', () => {
    for (const type of ['image/svg+xml', 'text/html', 'application/x-msdownload', '', 'png']) {
      expect(mediaTypeOf(type)).toBeNull();
    }
    expect(mediaTypeOf('constructor')).toBeNull();
    expect(mediaTypeOf('toString')).toBeNull();
  });

  it('reads a type from a name, by its extension', () => {
    expect(mediaTypeOfName('Notes.MD')).toBe('text/markdown');
    expect(mediaTypeOfName('cut.final.mov')).toBe('video/quicktime');
    expect(mediaTypeOfName('captions.srt')).toBe('application/x-subrip');
    expect(mediaTypeOfName('README')).toBeNull();
    expect(mediaTypeOfName('.png')).toBeNull();
    expect(mediaTypeOfName('setup.exe')).toBeNull();
  });

  it('recognizes each type by its first bytes', () => {
    for (const type of MEDIA_TYPE_NAMES) {
      expect(contentMatches(type, SAMPLES[type]), type).toBe(true);
    }
  });

  it('refuses contents of another type', () => {
    const html = ascii('<!doctype html><script>alert(1)</script>');
    for (const type of MEDIA_TYPE_NAMES) {
      if (MEDIA_TYPES[type].group === 'text') continue;
      expect(contentMatches(type, html), type).toBe(false);
    }
    expect(contentMatches('image/png', SAMPLES['image/jpeg'])).toBe(false);
    expect(contentMatches('image/webp', SAMPLES['audio/wav'])).toBe(false);
    expect(contentMatches('text/vtt', SAMPLES['text/plain'])).toBe(false);
    expect(contentMatches('text/vtt', ascii('WEBVTTX'))).toBe(false);
    expect(contentMatches('image/png', new Uint8Array())).toBe(false);
  });

  it('takes text only as UTF-8 without NUL bytes, a character cut off at the end aside', () => {
    expect(contentMatches('text/plain', concat(bytes(0xef, 0xbb, 0xbf), ascii('Hi')))).toBe(true);
    // "é" is 0xc3 0xa9: the head may end between its two bytes.
    expect(contentMatches('text/plain', concat(ascii('caf'), bytes(0xc3)))).toBe(true);
    expect(contentMatches('text/plain', concat(ascii('caf'), bytes(0xc3, 0x41)))).toBe(false);
    expect(contentMatches('text/csv', concat(ascii('a,b'), bytes(0)))).toBe(false);
    expect(contentMatches('text/markdown', SAMPLES['image/png'])).toBe(false);
    expect(contentMatches('text/vtt', concat(bytes(0xef, 0xbb, 0xbf), ascii('WEBVTT')))).toBe(true);
  });

  it('serves text with its character set', () => {
    expect(downloadContentType('text/csv')).toBe('text/csv; charset=utf-8');
    expect(downloadContentType('image/png')).toBe('image/png');
  });
});

describe('fileName', () => {
  it('keeps the last part of a path, cleaned', () => {
    expect(fileName('C:\\Users\\ada\\thumb v2.png', 'image/png')).toBe('thumb v2.png');
    expect(fileName('../../etc/cover.png', 'image/png')).toBe('cover.png');
    expect(fileName('  ..hidden?.png ', 'image/png')).toBe('hidden_.png');
    expect(fileName('a<b>c:"d"|e*.pdf', 'application/pdf')).toBe('a_b_c__d__e_.pdf');
    expect(fileName('line\nbreak\u202e.txt', 'text/plain')).toBe('line break.txt');
  });

  it('keeps an extension of its type, in its case, and adds one otherwise', () => {
    expect(fileName('Cover.PNG', 'image/png')).toBe('Cover.PNG');
    expect(fileName('photo.jpeg', 'image/jpeg')).toBe('photo.jpeg');
    expect(fileName('notes', 'text/plain')).toBe('notes.txt');
    expect(fileName('cover.exe', 'image/png')).toBe('cover.exe.png');
    expect(fileName('cover.', 'image/png')).toBe('cover.png');
    expect(fileName('', 'application/zip')).toBe('file.zip');
    expect(fileName('...', 'application/zip')).toBe('file.zip');
  });

  it(`shortens a long name to ${MAX_FILENAME_LENGTH} characters, keeping its extension`, () => {
    const name = fileName(`${'🎬'.repeat(300)}.mp4`, 'video/mp4');
    expect([...name]).toHaveLength(MAX_FILENAME_LENGTH);
    expect(name.endsWith('🎬.mp4')).toBe(true);
    expect([...fileName('a'.repeat(300), 'text/plain')]).toHaveLength(MAX_FILENAME_LENGTH);
  });

  it('always gives a name of its type, without a path or invisible characters', () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 400 }),
        fc.constantFrom(...MEDIA_TYPE_NAMES),
        (input, type) => {
          const name = fileName(input, type);
          expect(mediaTypeOfName(name)).toBe(type);
          expect([...name].length).toBeLessThanOrEqual(MAX_FILENAME_LENGTH);
          // Clean as a name is: no path, and none of the characters `cleanLine` removes.
          expect(cleanLine(name)).toBe(name);
          expect(name).not.toMatch(/[/\\]/);
          expect(name.startsWith('.')).toBe(false);
        },
      ),
    );
  });
});

describe('attachmentDisposition', () => {
  it('names the file in ASCII and in full', () => {
    expect(attachmentDisposition('cover.png')).toBe(
      `attachment; filename="cover.png"; filename*=UTF-8''cover.png`,
    );
    expect(attachmentDisposition('Café "final" (v2)*.pdf')).toBe(
      `attachment; filename="Caf_ _final_ (v2)*.pdf"; ` +
        `filename*=UTF-8''Caf%C3%A9%20%22final%22%20%28v2%29%2A.pdf`,
    );
  });
});

describe('planUpload', () => {
  it('takes the type the browser gives, or the one its name says', () => {
    expect(planUpload({ filename: 'cover.png', contentType: 'image/png', size: 10 })).toEqual({
      name: 'cover.png',
      mediaType: 'image/png',
      size: 10,
      title: 'cover.png',
    });
    expect(planUpload({ filename: 'guide.md', contentType: '', size: 10 }).mediaType).toBe(
      'text/markdown',
    );
    expect(planUpload({ filename: 'mix.m4a', contentType: null, size: 10 }).mediaType).toBe(
      'audio/mp4',
    );
    expect(
      planUpload({ filename: 'cut.MOV', contentType: 'application/octet-stream', size: 10 })
        .mediaType,
    ).toBe('video/quicktime');
    expect(
      planUpload({ filename: 'cover', contentType: 'image/jpg', size: 10, title: ' Cover ' }),
    ).toEqual({ name: 'cover.jpg', mediaType: 'image/jpeg', size: 10, title: 'Cover' });
  });

  it('refuses a type a project does not keep', () => {
    for (const input of [
      { filename: 'logo.svg', contentType: 'image/svg+xml' },
      { filename: 'page.html', contentType: 'text/html' },
      { filename: 'setup.exe', contentType: '' },
      { filename: 'setup.exe', contentType: 'application/octet-stream' },
      // The type given decides, not the name.
      { filename: 'cover.png', contentType: 'application/pdf+xml' },
    ]) {
      expect(fieldErrorsOf(() => planUpload({ ...input, size: 10 }))).toMatchObject({
        code: 'asset_invalid',
        fieldErrors: [{ path: 'contentType', code: 'type_not_allowed' }],
      });
    }
  });

  it('refuses an empty file, and one larger than its type allows', () => {
    for (const size of [0, -1, 1.5, Number.NaN]) {
      expect(
        fieldErrorsOf(() => planUpload({ filename: 'a.png', contentType: 'image/png', size })),
      ).toMatchObject({ fieldErrors: [{ path: 'size', code: 'file_empty' }] });
    }
    expect(
      planUpload({ filename: 'a.png', contentType: 'image/png', size: MAX_FILE_BYTES.image }).size,
    ).toBe(MAX_FILE_BYTES.image);
    expect(
      fieldErrorsOf(() =>
        planUpload({ filename: 'a.png', contentType: 'image/png', size: MAX_FILE_BYTES.image + 1 }),
      ),
    ).toMatchObject({
      fieldErrors: [
        { path: 'size', code: 'file_too_large', message: 'A file of this type has at most 25 MB.' },
      ],
    });
    expect(
      planUpload({ filename: 'cut.mp4', contentType: 'video/mp4', size: MAX_FILE_BYTES.video })
        .size,
    ).toBe(2 * 1024 ** 3);
  });

  it(`refuses a title over ${MAX_ASSET_TITLE_LENGTH} characters`, () => {
    const upload = { filename: 'a.png', contentType: 'image/png', size: 1 };
    expect(planUpload({ ...upload, title: 'é'.repeat(MAX_ASSET_TITLE_LENGTH) }).title).toHaveLength(
      MAX_ASSET_TITLE_LENGTH,
    );
    expect(
      fieldErrorsOf(() => planUpload({ ...upload, title: 'a'.repeat(MAX_ASSET_TITLE_LENGTH + 1) })),
    ).toMatchObject({ fieldErrors: [{ path: 'title', code: 'title_too_long' }] });
  });
});

describe('uploads', () => {
  const planned = planUpload({ filename: 'cover.png', contentType: 'image/png', size: 12 });
  const pending = pendingFile(
    planned,
    { id: ASSET, projectId: PROJECT, now: AT },
    { userId: ADA, via: 'web' },
  );

  it('waits as pending, kept by ids alone, until it expires', () => {
    expect(pending).toEqual({
      id: ASSET,
      projectId: PROJECT,
      scope: 'project',
      applicationId: null,
      kind: 'file',
      status: 'pending',
      title: 'cover.png',
      file: {
        name: 'cover.png',
        mediaType: 'image/png',
        size: 12,
        key: `projects/${PROJECT}/assets/${ASSET}`,
      },
      url: null,
      addedBy: ADA,
      via: 'web',
      createdAt: AT,
      expiresAt: new Date(AT.getTime() + PENDING_UPLOAD_TTL_MS),
      addedAt: null,
    });
    expect(assetKey(PROJECT, ASSET)).toBe(pending.file?.key);
    expect(assetOwnership(pending)).toEqual({ createdBy: ADA });
  });

  it('completes until it expires', () => {
    expect(() =>
      assertUploadOpen(pending, new Date(pending.expiresAt!.getTime() - 1)),
    ).not.toThrow();
    const error = thrown(() => assertUploadOpen(pending, pending.expiresAt!));
    expect(error).toBeInstanceOf(InvalidState);
    expect(error.code).toBe('upload_expired');
  });

  it('becomes the project’s once completed', () => {
    const later = new Date(AT.getTime() + 60_000);
    expect(readyFile(pending, later)).toEqual({
      ...pending,
      status: 'ready',
      expiresAt: null,
      addedAt: later,
    });
  });

  it('finds nothing wrong with the file announced', () => {
    const stored = { size: 12, contentType: 'image/png' };
    expect(uploadMismatches(pending.file!, stored, SAMPLES['image/png'])).toEqual([]);
    expect(uploadMismatches(pending.file!, { ...stored, contentType: 'IMAGE/PNG' }, null)).toEqual(
      [],
    );
  });

  it('finds a size, a type or contents other than announced', () => {
    const file = pending.file!;
    expect(uploadMismatches(file, { size: 13, contentType: 'image/png' }, null)).toMatchObject([
      { path: 'size', code: 'size_mismatch' },
    ]);
    expect(uploadMismatches(file, { size: 12, contentType: 'text/html' }, null)).toMatchObject([
      { path: 'contentType', code: 'type_mismatch' },
    ]);
    expect(uploadMismatches(file, { size: 99, contentType: '' }, null)).toMatchObject([
      { code: 'size_mismatch' },
      { code: 'type_mismatch', message: 'The file was stored as no type, not image/png.' },
    ]);
    expect(
      uploadMismatches(file, { size: 12, contentType: 'image/png' }, ascii('<html>')),
    ).toMatchObject([{ path: 'contentType', code: 'content_mismatch' }]);
    const error = uploadMismatch(
      uploadMismatches(file, { size: 13, contentType: 'image/png' }, null),
    );
    expect(error).toBeInstanceOf(Validation);
    expect(error.code).toBe('upload_mismatch');
  });

  it(`keeps a project to ${formatBytes(PROJECT_STORAGE_BYTES)}`, () => {
    expect(() => assertRoomFor(1, PROJECT_STORAGE_BYTES - 1)).not.toThrow();
    const error = thrown(() => assertRoomFor(2, PROJECT_STORAGE_BYTES - 1));
    expect(error).toBeInstanceOf(InvalidState);
    expect(error.code).toBe('storage_full');
    expect(error.details).toEqual({
      usedBytes: PROJECT_STORAGE_BYTES - 1,
      limitBytes: PROJECT_STORAGE_BYTES,
    });
  });

  it('words sizes as people read them', () => {
    expect(formatBytes(500)).toBe('1 KB');
    expect(formatBytes(1536 * 1024)).toBe('1.5 MB');
    expect(formatBytes(PROJECT_STORAGE_BYTES)).toBe('10 GB');
  });
});

describe('links', () => {
  it('takes whole web links, normalized', () => {
    expect(checkLink(' https://YouTube.com/watch?v=abc ').href).toBe(
      'https://youtube.com/watch?v=abc',
    );
    expect(checkLink('http://example.com').href).toBe('http://example.com/');
  });

  it('refuses links that are not to the web', () => {
    for (const url of [
      'javascript:alert(1)',
      'JavaScript:alert(document.cookie)',
      'file:///etc/passwd',
      'data:text/html,<script>alert(1)</script>',
      'ftp://example.com/file',
      'mailto:ada@example.com',
    ]) {
      expect(
        fieldErrorsOf(() => checkLink(url)),
        url,
      ).toMatchObject({
        code: 'asset_invalid',
        fieldErrors: [{ path: 'url', code: 'url_scheme_not_allowed' }],
      });
    }
  });

  it('refuses a link that is not whole, holds a password or runs too long', () => {
    for (const url of ['youtube.com/watch', 'https://', 'not a link']) {
      expect(fieldErrorsOf(() => checkLink(url)).fieldErrors).toMatchObject([
        { code: 'url_invalid' },
      ]);
    }
    expect(
      fieldErrorsOf(() => checkLink('https://ada:secret@example.com/')).fieldErrors,
    ).toMatchObject([{ code: 'url_invalid' }]);
    expect(
      fieldErrorsOf(() => checkLink(`https://example.com/${'a'.repeat(MAX_LINK_LENGTH)}`))
        .fieldErrors,
    ).toMatchObject([{ code: 'url_too_long' }]);
    // Characters the URL encodes may take it over the limit only once encoded.
    expect(
      fieldErrorsOf(() => checkLink(`https://example.com/${'é'.repeat(MAX_LINK_LENGTH / 2)}`))
        .fieldErrors,
    ).toMatchObject([{ code: 'url_too_long' }]);
  });

  it('is named by its site and path when no title is given', () => {
    expect(linkTitle(new URL('https://www.youtube.com/watch?v=abc'))).toBe('youtube.com/watch');
    expect(linkTitle(new URL('https://vimeo.com/'))).toBe('vimeo.com');
    expect(linkTitle(new URL('https://example.com/a/b/'))).toBe('example.com/a/b');
  });

  it('is ready as soon as it is added', () => {
    const link = newLink(
      { url: 'https://youtu.be/abc', title: null },
      { id: ASSET, projectId: PROJECT, now: AT },
      { userId: ADA, via: 'claude_code' },
    );
    expect(link).toEqual({
      id: ASSET,
      projectId: PROJECT,
      scope: 'project',
      applicationId: null,
      kind: 'link',
      status: 'ready',
      title: 'youtu.be/abc',
      file: null,
      url: 'https://youtu.be/abc',
      addedBy: ADA,
      via: 'claude_code',
      createdAt: AT,
      expiresAt: null,
      addedAt: AT,
    });
    expect(
      newLink(
        { url: 'https://youtu.be/abc', title: 'The finished cut' },
        { id: ASSET, projectId: PROJECT, now: AT },
        { userId: ADA, via: 'web' },
      ).title,
    ).toBe('The finished cut');
  });
});
