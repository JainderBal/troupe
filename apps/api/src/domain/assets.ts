import { type FieldError, InvalidState, Validation } from './errors.js';
import type { OwnedResource } from './policies.js';
import { cleanLine, textLength } from './text.js';
import { hostOf } from './urls.js';
import type { ActorChannel } from './users.js';

/**
 * Files and links (#24): what creators share in a project, such as guides, thumbnails, exports
 * and links to their finished pieces. Footage itself stays on each creator's computer.
 *
 * A file goes from the browser straight to storage, through a short-lived signed URL, so it never
 * passes through the API. Until its uploader completes it, it is `pending` and only they see it;
 * completing checks what storage holds against what they said they would send, so a file is
 * always the type it claims to be. A link is stored as typed and never fetched, so it cannot make
 * the server reach anything.
 */
export const ASSET_KINDS = ['file', 'link'] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

export const ASSET_STATUSES = ['pending', 'ready'] as const;
export type AssetStatus = (typeof ASSET_STATUSES)[number];

/**
 * Whose a file is. A `project` asset is the whole project's. An `application` file (#93) is an
 * applicant's, sent with their application: only they and the project's owners see it, and it
 * never joins the project's files and links.
 */
export const ASSET_SCOPES = ['project', 'application'] as const;
export type AssetScope = (typeof ASSET_SCOPES)[number];

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

/** What a file is, which decides how large it may be. */
export const MEDIA_GROUPS = ['image', 'document', 'text', 'audio', 'video', 'archive'] as const;
export type MediaGroup = (typeof MEDIA_GROUPS)[number];

/** The largest file of each group, in bytes. */
export const MAX_FILE_BYTES: Readonly<Record<MediaGroup, number>> = {
  image: 25 * MIB,
  document: 100 * MIB,
  text: 10 * MIB,
  audio: 500 * MIB,
  video: 2 * GIB,
  archive: 2 * GIB,
};

/** How much a project may store: its files, those still uploading included. */
export const PROJECT_STORAGE_BYTES = 10 * GIB;

/** How many bytes from a file's start are checked against its type. */
export const SNIFF_BYTES = 4_096;

/** How long a signed upload URL can start an upload. */
export const UPLOAD_URL_TTL_MS = 15 * 60_000;
/**
 * How long an upload may stay pending before the cleanup job removes it. Far longer than an
 * upload URL lasts, so nothing can arrive for an upload once it is gone.
 */
export const PENDING_UPLOAD_TTL_MS = 6 * 60 * 60_000;
/** How long a signed download URL works. */
export const DOWNLOAD_URL_TTL_MS = 5 * 60_000;

export const MAX_ASSET_TITLE_LENGTH = 200;
export const MAX_FILENAME_LENGTH = 200;
export const MAX_LINK_LENGTH = 2_000;
export const MAX_TASK_ATTACHMENTS = 20;

/** A file as storage holds it. */
export interface StoredFile {
  /** The name it downloads as, always with an extension of its type. */
  readonly name: string;
  readonly mediaType: MediaType;
  /** In bytes. */
  readonly size: number;
  /** Where storage keeps it (`assetKey`). */
  readonly key: string;
}

export interface Asset {
  readonly id: string;
  readonly projectId: string;
  readonly scope: AssetScope;
  /** The application an `application` file went in with; null until it does, and for the rest. */
  readonly applicationId: string | null;
  readonly kind: AssetKind;
  /** Links are ready as soon as they are added. */
  readonly status: AssetStatus;
  readonly title: string;
  /** Set exactly for files. */
  readonly file: StoredFile | null;
  /** Set exactly for links: an http(s) URL, never fetched. */
  readonly url: string | null;
  /** Who added it: whoever uploaded the file or added the link. */
  readonly addedBy: string;
  /** How: in the web app, or through their own Claude Code. */
  readonly via: ActorChannel;
  readonly createdAt: Date;
  /** While pending: when it is removed unless completed. */
  readonly expiresAt: Date | null;
  /** Once ready: when it joined the project's files and links. */
  readonly addedAt: Date | null;
}

/** Whom an asset belongs to under an `own` grant: whoever added it. */
export function assetOwnership(asset: Pick<Asset, 'addedBy'>): OwnedResource {
  return { createdBy: asset.addedBy };
}

/** Where storage keeps a project's file: ids only, nothing a person typed. */
export function assetKey(projectId: string, assetId: string): string {
  return `projects/${projectId}/assets/${assetId}`;
}

// --- Media types --------------------------------------------------------------------------------

interface MediaTypeRule {
  readonly group: MediaGroup;
  /** Lowercase, without the dot. The first is the one added to names without any of them. */
  readonly extensions: readonly [string, ...string[]];
  /** Whether a file's first bytes (up to `SNIFF_BYTES`) look like this type. */
  readonly matches: (head: Uint8Array) => boolean;
}

function bytesAt(head: Uint8Array, offset: number, expected: readonly number[]): boolean {
  return expected.every((byte, index) => head[offset + index] === byte);
}

function asciiAt(head: Uint8Array, offset: number, text: string): boolean {
  return bytesAt(
    head,
    offset,
    [...text].map((char) => char.charCodeAt(0)),
  );
}

const UTF8_BOM = [0xef, 0xbb, 0xbf];

/** Text: UTF-8 (a character cut off at the end of `head` is fine), with no NUL bytes. */
function isUtf8Text(head: Uint8Array): boolean {
  if (head.includes(0)) return false;
  try {
    // `stream` leaves a character cut off at the end undecoded rather than an error.
    new TextDecoder('utf-8', { fatal: true }).decode(head, { stream: true });
    return true;
  } catch {
    return false;
  }
}

/** A WebVTT caption file: UTF-8 text that starts with `WEBVTT`, perhaps after a byte-order mark. */
function isWebVtt(head: Uint8Array): boolean {
  const start = bytesAt(head, 0, UTF8_BOM) ? 3 : 0;
  if (!asciiAt(head, start, 'WEBVTT') || !isUtf8Text(head)) return false;
  const next = head[start + 6];
  return next === undefined || next === 0x20 || next === 0x09 || next === 0x0a || next === 0x0d;
}

/** A RIFF container of this form: `WAVE` audio or a `WEBP` image. */
function isRiff(form: string): (head: Uint8Array) => boolean {
  return (head) => asciiAt(head, 0, 'RIFF') && asciiAt(head, 8, form);
}

/** An ISO media file (MP4, M4A): its first box says what kind of file it is. */
function isIsoMedia(head: Uint8Array): boolean {
  return asciiAt(head, 4, 'ftyp');
}

/** A QuickTime movie: an ISO-style first box, or one of the boxes older movies start with. */
function isQuickTime(head: Uint8Array): boolean {
  return ['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip', 'pnot'].some((box) =>
    asciiAt(head, 4, box),
  );
}

/** MP3: an ID3 tag, or straight away an MPEG audio frame. */
function isMp3(head: Uint8Array): boolean {
  return asciiAt(head, 0, 'ID3') || (head[0] === 0xff && ((head[1] ?? 0) & 0xe0) === 0xe0);
}

/** A ZIP archive, which Word, Excel and PowerPoint files are too. */
function isZip(head: Uint8Array): boolean {
  return bytesAt(head, 0, [0x50, 0x4b, 0x03, 0x04]) || bytesAt(head, 0, [0x50, 0x4b, 0x05, 0x06]);
}

function startsWith(...signatures: readonly (readonly number[])[]) {
  return (head: Uint8Array) => signatures.some((signature) => bytesAt(head, 0, signature));
}

/**
 * The types of file a project may hold. SVG and HTML are not among them: a browser runs the
 * scripts they can carry.
 */
export const MEDIA_TYPES = {
  'image/png': {
    group: 'image',
    extensions: ['png'],
    matches: startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  },
  'image/jpeg': {
    group: 'image',
    extensions: ['jpg', 'jpeg'],
    matches: startsWith([0xff, 0xd8, 0xff]),
  },
  'image/gif': {
    group: 'image',
    extensions: ['gif'],
    matches: (head) => asciiAt(head, 0, 'GIF87a') || asciiAt(head, 0, 'GIF89a'),
  },
  'image/webp': { group: 'image', extensions: ['webp'], matches: isRiff('WEBP') },
  'application/pdf': {
    group: 'document',
    extensions: ['pdf'],
    matches: (head) => asciiAt(head, 0, '%PDF-'),
  },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': {
    group: 'document',
    extensions: ['docx'],
    matches: isZip,
  },
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': {
    group: 'document',
    extensions: ['xlsx'],
    matches: isZip,
  },
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': {
    group: 'document',
    extensions: ['pptx'],
    matches: isZip,
  },
  'text/plain': { group: 'text', extensions: ['txt'], matches: isUtf8Text },
  'text/markdown': { group: 'text', extensions: ['md', 'markdown'], matches: isUtf8Text },
  'text/csv': { group: 'text', extensions: ['csv'], matches: isUtf8Text },
  'text/vtt': { group: 'text', extensions: ['vtt'], matches: isWebVtt },
  'application/x-subrip': { group: 'text', extensions: ['srt'], matches: isUtf8Text },
  'audio/mpeg': { group: 'audio', extensions: ['mp3'], matches: isMp3 },
  'audio/wav': { group: 'audio', extensions: ['wav'], matches: isRiff('WAVE') },
  'audio/mp4': { group: 'audio', extensions: ['m4a'], matches: isIsoMedia },
  'video/mp4': { group: 'video', extensions: ['mp4'], matches: isIsoMedia },
  'video/quicktime': { group: 'video', extensions: ['mov'], matches: isQuickTime },
  'video/webm': {
    group: 'video',
    extensions: ['webm'],
    matches: startsWith([0x1a, 0x45, 0xdf, 0xa3]),
  },
  'application/zip': { group: 'archive', extensions: ['zip'], matches: isZip },
} as const satisfies Record<string, MediaTypeRule>;

export type MediaType = keyof typeof MEDIA_TYPES;
export const MEDIA_TYPE_NAMES = Object.keys(MEDIA_TYPES) as readonly MediaType[];

/** Other names browsers and systems give the same types. */
const MEDIA_TYPE_ALIASES: Readonly<Record<string, MediaType>> = {
  'image/jpg': 'image/jpeg',
  'image/pjpeg': 'image/jpeg',
  'text/x-markdown': 'text/markdown',
  'text/x-srt': 'application/x-subrip',
  'application/srt': 'application/x-subrip',
  'audio/mp3': 'audio/mpeg',
  'audio/x-wav': 'audio/wav',
  'audio/wave': 'audio/wav',
  'audio/vnd.wave': 'audio/wav',
  'audio/x-m4a': 'audio/mp4',
  'audio/m4a': 'audio/mp4',
  'application/x-zip-compressed': 'application/zip',
  'application/x-zip': 'application/zip',
};

function isMediaType(value: string): value is MediaType {
  return Object.hasOwn(MEDIA_TYPES, value);
}

/** The type a content type names, ignoring its parameters and case, or null for none we keep. */
export function mediaTypeOf(contentType: string): MediaType | null {
  const name = (contentType.split(';')[0] ?? '').trim().toLowerCase();
  if (isMediaType(name)) return name;
  return Object.hasOwn(MEDIA_TYPE_ALIASES, name) ? (MEDIA_TYPE_ALIASES[name] ?? null) : null;
}

/** The type a file name's extension stands for, or null. */
export function mediaTypeOfName(name: string): MediaType | null {
  const extension = extensionOf(name);
  if (extension === null) return null;
  return (
    MEDIA_TYPE_NAMES.find((type) => mediaTypeRule(type).extensions.includes(extension)) ?? null
  );
}

function mediaTypeRule(type: MediaType): MediaTypeRule {
  return MEDIA_TYPES[type];
}

export function mediaGroupOf(type: MediaType): MediaGroup {
  return mediaTypeRule(type).group;
}

/** Whether a file's first bytes look like its type: a PNG starts as PNGs do, text is UTF-8. */
export function contentMatches(type: MediaType, head: Uint8Array): boolean {
  return head.length > 0 && mediaTypeRule(type).matches(head);
}

/**
 * The `Content-Type` a download is served with: the file's type, and for text the character set
 * its first bytes were checked to be in.
 */
export function downloadContentType(type: MediaType): string {
  return mediaGroupOf(type) === 'text' ? `${type}; charset=utf-8` : type;
}

// --- Names and titles ---------------------------------------------------------------------------

/** Lowercase, without the dot; null when there is none. */
function extensionOf(name: string): string | null {
  const dot = name.lastIndexOf('.');
  return dot <= 0 || dot === name.length - 1 ? null : name.slice(dot + 1).toLowerCase();
}

/** At most `max` characters, as people count them. */
function truncate(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : chars.slice(0, max).join('');
}

/**
 * The name a file downloads as: the last part of the name it was uploaded with, cleaned of what
 * file systems refuse, and ending in an extension of its type. `notes` uploaded as plain text is
 * `notes.txt`; `cover.exe` uploaded as a PNG is `cover.exe.png`, so it never opens as something
 * else.
 */
export function fileName(input: string, type: MediaType): string {
  const base = input.split(/[/\\]/).at(-1) ?? '';
  const cleaned =
    cleanLine(base)
      .replace(/[<>:"|?*]/g, '_')
      .replace(/^[.\s]+|[.\s]+$/g, '') || 'file';
  const { extensions } = mediaTypeRule(type);
  const extension = extensionOf(cleaned);
  // A known extension keeps its case (`cover.PNG`); any other name gets the type's own.
  const known = extension !== null && extensions.includes(extension);
  const stem = known ? cleaned.slice(0, -(extension.length + 1)) : cleaned;
  const suffix = known ? cleaned.slice(-(extension.length + 1)) : `.${extensions[0]}`;
  return `${truncate(stem, MAX_FILENAME_LENGTH - suffix.length)}${suffix}`;
}

/**
 * `Content-Disposition` for a download: always an attachment, so a browser saves it rather than
 * shows it, with the name in plain ASCII and in full (RFC 6266).
 */
export function attachmentDisposition(name: string): string {
  const fallback = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

/** A file or link that breaks a rule: every rule it breaks, the first one's message on top. */
export function assetInvalid(errors: readonly FieldError[]): Validation {
  return new Validation('asset_invalid', errors[0]?.message ?? 'Check the file or link.', errors);
}

/**
 * A title as given, or `fallback` when none was.
 *
 * @throws Validation `asset_invalid` (`title_too_long`)
 */
export function assetTitle(input: string | null | undefined, fallback: string): string {
  const title = cleanLine(input ?? '');
  if (title === '') return truncate(fallback, MAX_ASSET_TITLE_LENGTH);
  if (textLength(title) > MAX_ASSET_TITLE_LENGTH) {
    throw assetInvalid([
      {
        path: 'title',
        code: 'title_too_long',
        message: `A title has at most ${MAX_ASSET_TITLE_LENGTH} characters.`,
      },
    ]);
  }
  return title;
}

// --- Uploads ------------------------------------------------------------------------------------

export interface UploadInput {
  /** The file's name on the uploader's computer. */
  readonly filename: string;
  /**
   * What the browser says it is. Left out, empty or `application/octet-stream` (what browsers say
   * of a type they do not know), the name's extension decides.
   */
  readonly contentType?: string | null;
  /** In bytes. */
  readonly size: number;
  readonly title?: string | null;
}

/** What an upload will store, and what to call it. */
export interface PlannedUpload {
  readonly name: string;
  readonly mediaType: MediaType;
  readonly size: number;
  readonly title: string;
}

/**
 * Checks a file someone is about to upload: a type a project may hold, and a size its group
 * allows.
 *
 * @throws Validation `asset_invalid` (`type_not_allowed`, `file_empty`, `file_too_large`,
 *   `title_too_long`)
 */
export function planUpload(input: UploadInput): PlannedUpload {
  const declared = input.contentType?.trim() ?? '';
  const unknown = declared === '' || mediaTypeOfUnknown(declared);
  const mediaType = unknown ? mediaTypeOfName(input.filename) : mediaTypeOf(declared);
  if (mediaType === null) {
    throw assetInvalid([
      {
        path: 'contentType',
        code: 'type_not_allowed',
        message:
          'Troupe keeps images, PDFs, documents, text and captions, audio, video exports and ZIP ' +
          'files. Share anything else as a link.',
      },
    ]);
  }
  const max = MAX_FILE_BYTES[mediaGroupOf(mediaType)];
  if (!Number.isSafeInteger(input.size) || input.size < 1) {
    throw assetInvalid([{ path: 'size', code: 'file_empty', message: 'This file is empty.' }]);
  }
  if (input.size > max) {
    throw assetInvalid([
      {
        path: 'size',
        code: 'file_too_large',
        message: `A file of this type has at most ${formatBytes(max)}.`,
      },
    ]);
  }
  const name = fileName(input.filename, mediaType);
  return { name, mediaType, size: input.size, title: assetTitle(input.title, name) };
}

/** Whether a content type says only that the type is not known. */
function mediaTypeOfUnknown(contentType: string): boolean {
  return (contentType.split(';')[0] ?? '').trim().toLowerCase() === 'application/octet-stream';
}

/** `25 MB`, `2 GB`: sizes as people read them, in binary units. */
export function formatBytes(bytes: number): string {
  if (bytes >= GIB) return `${Number((bytes / GIB).toFixed(1))} GB`;
  if (bytes >= MIB) return `${Number((bytes / MIB).toFixed(1))} MB`;
  return `${Math.ceil(bytes / 1024)} KB`;
}

/**
 * Refuses an upload that would take the project past `PROJECT_STORAGE_BYTES`.
 *
 * @throws InvalidState `storage_full`
 */
export function assertRoomFor(size: number, usedBytes: number): void {
  if (usedBytes + size <= PROJECT_STORAGE_BYTES) return;
  throw new InvalidState(
    'storage_full',
    `This project holds ${formatBytes(PROJECT_STORAGE_BYTES)} of files. Delete some to make room.`,
    { details: { usedBytes, limitBytes: PROJECT_STORAGE_BYTES } },
  );
}

/** A file upload, waiting for its uploader to send the file and complete it. */
export function pendingFile(
  upload: PlannedUpload,
  at: { readonly id: string; readonly projectId: string; readonly now: Date },
  by: { readonly userId: string; readonly via: ActorChannel },
): Asset {
  return {
    id: at.id,
    projectId: at.projectId,
    scope: 'project',
    applicationId: null,
    kind: 'file',
    status: 'pending',
    title: upload.title,
    file: {
      name: upload.name,
      mediaType: upload.mediaType,
      size: upload.size,
      key: assetKey(at.projectId, at.id),
    },
    url: null,
    addedBy: by.userId,
    via: by.via,
    createdAt: at.now,
    expiresAt: new Date(at.now.getTime() + PENDING_UPLOAD_TTL_MS),
    addedAt: null,
  };
}

/** What storage reports about a stored object. */
export interface StoredObject {
  readonly size: number;
  /** The content type it was stored with. */
  readonly contentType: string;
}

/**
 * Whether an upload may be completed now.
 *
 * @throws InvalidState `upload_expired` once it is past its expiry
 */
export function assertUploadOpen(asset: Pick<Asset, 'expiresAt'>, now: Date): void {
  if (asset.expiresAt !== null && asset.expiresAt.getTime() <= now.getTime()) {
    throw new InvalidState('upload_expired', 'This upload expired. Upload the file again.');
  }
}

/**
 * How what storage holds differs from what was to be uploaded: its size, its type, or its first
 * bytes (`head`, which a caller reads only when size and type match). Empty when they agree.
 */
export function uploadMismatches(
  expected: Pick<StoredFile, 'mediaType' | 'size'>,
  stored: StoredObject,
  head: Uint8Array | null,
): FieldError[] {
  const errors: FieldError[] = [];
  if (stored.size !== expected.size) {
    errors.push({
      path: 'size',
      code: 'size_mismatch',
      message: `The file stored has ${stored.size} bytes, not the ${expected.size} announced.`,
    });
  }
  if (mediaTypeOf(stored.contentType) !== expected.mediaType) {
    errors.push({
      path: 'contentType',
      code: 'type_mismatch',
      message: `The file was stored as ${stored.contentType || 'no type'}, not ${expected.mediaType}.`,
    });
  } else if (head !== null && !contentMatches(expected.mediaType, head)) {
    errors.push({
      path: 'contentType',
      code: 'content_mismatch',
      message: `The file's contents are not ${expected.mediaType}.`,
    });
  }
  return errors;
}

/**
 * The error for an upload whose stored file is not what was announced: it is removed, and the
 * uploader may send the right one to the same URL while it lasts.
 */
export function uploadMismatch(errors: readonly FieldError[]): Validation {
  return new Validation(
    'upload_mismatch',
    'The file stored is not the one announced, so it was removed.',
    errors,
  );
}

/** The upload, completed: the file is now the project's. */
export function readyFile(asset: Asset, at: Date): Asset {
  return { ...asset, status: 'ready', expiresAt: null, addedAt: at };
}

// --- Links --------------------------------------------------------------------------------------

/**
 * Checks a link someone adds: a whole http(s) URL, without a user name or password. It is
 * stored, never fetched: Troupe's servers never open it.
 *
 * @returns the URL in its normalized form
 * @throws Validation `asset_invalid` (`url_too_long`, `url_invalid`, `url_scheme_not_allowed`)
 */
export function checkLink(value: string): URL {
  const text = value.trim();
  const refuse = (code: string, message: string) => assetInvalid([{ path: 'url', code, message }]);
  if (text.length > MAX_LINK_LENGTH) {
    throw refuse('url_too_long', `A link has at most ${MAX_LINK_LENGTH} characters.`);
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw refuse('url_invalid', 'Enter the whole link, starting with https://.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw refuse('url_scheme_not_allowed', 'Only web links can be shared: https:// or http://.');
  }
  if (url.username !== '' || url.password !== '') {
    throw refuse('url_invalid', 'A link cannot hold a user name or password.');
  }
  if (hostOf(url) === '') throw refuse('url_invalid', 'Enter the whole link, with its site.');
  if (url.href.length > MAX_LINK_LENGTH) {
    throw refuse('url_too_long', `A link has at most ${MAX_LINK_LENGTH} characters.`);
  }
  return url;
}

/** A link's title when none is given: its site and path, `youtube.com/watch`. */
export function linkTitle(url: URL): string {
  const site = hostOf(url).replace(/^www\./, '');
  return url.pathname === '/' ? site : `${site}${url.pathname.replace(/\/$/, '')}`;
}

/** A link, ready at once. */
export function newLink(
  input: { readonly url: string; readonly title?: string | null },
  at: { readonly id: string; readonly projectId: string; readonly now: Date },
  by: { readonly userId: string; readonly via: ActorChannel },
): Asset {
  const url = checkLink(input.url);
  return {
    id: at.id,
    projectId: at.projectId,
    scope: 'project',
    applicationId: null,
    kind: 'link',
    status: 'ready',
    title: assetTitle(input.title, linkTitle(url)),
    file: null,
    url: url.href,
    addedBy: by.userId,
    via: by.via,
    createdAt: at.now,
    expiresAt: null,
    addedAt: at.now,
  };
}
